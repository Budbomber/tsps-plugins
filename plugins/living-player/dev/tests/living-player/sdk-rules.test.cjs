"use strict";
// TSPS's Player SDK rules, applied to Living Player's code. Upstream's guards (bot-scripts-no-server-hacks, player-sdk-surface,
// bot-scripts-no-admin) scan only TSPS's own tree, so these checks run the same rules over plugins/*/src. The hack list and the API
// are read from the configured TSPS checkout, so they follow the pin.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { checkout: checkoutPath } = require("../../scripts/tsps-baseline.cjs");

const ROOT = path.join(__dirname, "..", "..", "../..");
const TSPS = path.join(checkoutPath(), "server");
const sources = () => fs.readdirSync(ROOT).flatMap((pkg) => {
  const dir = path.join(ROOT, pkg, "src");
  return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".js") && !/Data\.LivingPlayer|WorldIndex|Methods\.LivingPlayer/.test(f))
    .map((f) => ({ file: `${pkg}/src/${f}`, text: fs.readFileSync(path.join(dir, f), "utf8") })) : [];
});
const hits = (re) => sources().flatMap(({ file, text }) => [...text.matchAll(re)].map((m) => `${file}: ${m[0]}`));

test("no sdk.plan, sdk.admin or sdk.server: a player has none of them", () => {
  assert.deepEqual(hits(/\bsdk\s*\.\s*(plan|admin|server)\b/g), []);
});

test("no own-player server hack (upstream's HACKS list)", () => {
  const guard = fs.readFileSync(path.join(TSPS, "tests", "bot-scripts-no-server-hacks.test.cjs"), "utf8");
  const hacks = [...guard.match(/const HACKS = \[([^\]]+)\]/)[1].matchAll(/"([a-zA-Z]+)"/g)].map((m) => m[1]);
  assert.ok(hacks.length > 10, "read the HACKS list from the checkout");
  assert.deepEqual(hits(new RegExp(`\\.(${hacks.join("|")})\\(`, "g")), []);
});

test("no TSPS server internals required", () => {
  assert.deepEqual(hits(/require\([^)]*(?:\/dist\/|src\/main|server\/plugins|PluginManager|\/game\/)[^)]*\)/g), []);
});

// SDK names from our own upstream PRs that the pinned checkout does not have yet: name -> its file in docs/sdk-prs. Each is called only
// where the SDK has it (typeof), and leaves this list as soon as the pin does.
const PENDING = {};

test("every SDK name called exists in the checkout's API.md", () => {
  const api = fs.readFileSync(path.join(TSPS, "plugins", "player-sdk", "API.md"), "utf8");
  const known = new Set([...api.matchAll(/sdk\.(?:(?:client\.)?(?:read|queries|write|actions)|data\.(?:cache|db|server))\.([a-zA-Z]+)/g)].map((m) => m[1]));
  const called = hits(/\b(?:sdk|actions)\s*\.\s*([a-zA-Z]+)\s*\??\.?\(/g);
  for (const [name, pr] of Object.entries(PENDING)) {
    assert.ok(!known.has(name), name + " is in the checkout now: take it off PENDING");
    assert.ok(fs.existsSync(path.join(__dirname, "..", "..", "docs", "sdk-prs", pr)), name + ": no PR on file");
    assert.ok(hits(new RegExp("typeof actions\\?\\." + name + " !== \"function\"", "g")).length, name + " is called without asking whether the SDK has it");
  }
  const missing = called.map((hit) => [hit, hit.match(/\.\s*([a-zA-Z]+)\s*\??\.?\($/)[1]]).filter(([, name]) => !known.has(name) && !(name in PENDING)).map(([hit]) => hit);
  assert.deepEqual([...new Set(missing)], [], "a name the SDK does not have: use one from API.md or record an SDK row");
});

test("the adapter finds a raw click on both SDK shapes: write.useItem, or the flat SDK's sendUseItem", () => {
  const { adapt } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
  const calls = [];
  const grouped = adapt({ sdk: { read: {}, write: { useItem: (slot) => calls.push("write " + slot) } } }).sdk;
  const flat = adapt({ sdk: { sendUseItem: (slot) => calls.push("flat " + slot) } }).sdk;
  grouped.useItem(1);
  flat.useItem(2);
  assert.deepEqual(calls, ["write 1", "flat 2"]);
  assert.equal(adapt({ sdk: { sendUseItem() {} } }).sdk.getInventory, undefined, "only clicks fall back to send*");
});

test("a failed route is remembered per player for a while, so a new session does not search for it again; a found one is kept only for a minute on the same tile", () => {
    const { rememberingPlans, failedRoutes, gatedRoutes, FAILED_ROUTE_MS, GATED_MS } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    failedRoutes.clear(); gatedRoutes.clear(); require("../../../../living-player/src/Sdk.LivingPlayer.js").plannedRoutes.clear();
    let searches = 0, clock = 0, who = "Pip";
    const plan = (x) => { searches += 1; return { result: x === 1 ? "planned" : "needs-requirements" }; };
    const session = () => rememberingPlans(plan, () => who, () => ({ x: 3222, y: 3218, z: 0 }), () => clock);
    const first = session();
    assert.strictEqual(first(2, 0, 0).result, "needs-requirements");
    assert.strictEqual(session()(2, 0, 0).result, "needs-requirements", "the next session remembers it");
    assert.strictEqual(searches, 1);
    session()(1, 0, 0); session()(1, 0, 0);
    assert.strictEqual(searches, 2, "a planned route is not searched twice within the minute from the same tile");
    clock += 61 * 1000; session()(1, 0, 0);
    assert.strictEqual(searches, 3, "and is searched again after it (the world may change)");
    who = "Tam";
    session()(2, 0, 0);
    assert.strictEqual(searches, 4, "another player has its own memory");
    // A gate (needs-requirements) is kept the longer of the two memories (GATED_MS), then forgotten.
    who = "Pip"; clock = FAILED_ROUTE_MS + 1;
    session()(2, 0, 0);
    assert.strictEqual(searches, 4, "a gate outlives the failed-route memory");
    clock = Math.max(FAILED_ROUTE_MS, GATED_MS) + 1;
    session()(2, 0, 0);
    assert.strictEqual(searches, 5, "forgotten after a while");
    assert.deepStrictEqual([first.stats.searched, first.stats.failed], [1, 1]);
});

test("failed route searches have a per-player budget: past it, no more searching that minute (the 172 s tick)", () => {
    const { rememberingPlans, failedRoutes, failedSpent } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    failedRoutes.clear(); failedSpent.clear();
    let searches = 0, clock = 0, who = "Roof";
    const slow = () => { searches += 1; const end = Date.now() + 15; while (Date.now() < end) { /* a search that proves no route */ } return { result: "no-route" }; };
    const go = rememberingPlans(slow, () => who, () => ({ x: 3209, y: 3220, z: 2 }), () => clock, undefined, 40);
    for (let i = 0; i < 81; i++) go(3360 + i, 2996, 0);
    assert.ok(searches <= 4, "searched " + searches + " of 81 before the budget stopped it");
    assert.strictEqual(go(1, 1, 0).reason, "route search budget spent");
    assert.ok(go.stats.budgeted >= 77);
    const before = searches;
    who = "Other"; go(9999, 1, 0);
    assert.strictEqual(searches, before + 1, "another player's budget is its own");
    who = "Roof"; clock = 61000; go(7777, 1, 0);
    assert.strictEqual(searches, before + 2, "a new minute searches again");
});

// Live 2026-12-23: the way to Keldagrim was checked for monsters along a charter ship's route, which the walk never takes: it went over White
// Wolf Mountain instead, and new accounts died there.
test("a route is planned as the walk goes it: without the charter ships, unless asked for", async () => {
    const { adapt } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    const seen = [], plan = (x, y, z, o) => { seen.push(o); return { result: "planned", legs: [] }; };
    const ctx = adapt({ sdk: { planTravel: plan }, actions: { planRoute: async (...a) => plan(...a) } });
    await ctx.plan(2855, 10161, 0);
    await ctx.plan(2855, 10162, 0, { reach: 2 });
    ctx.sdk.planTravel(2855, 10163, 0);
    await ctx.plan(2855, 10164, 0, { avoid: [] });
    assert.deepStrictEqual(seen, [{ avoid: ["charter_ships"] }, { avoid: ["charter_ships"], reach: 2 }, { avoid: ["charter_ships"] }, { avoid: [] }]);
});

test("plans spread over ticks (actions.planRoute) are remembered too, except a search-limit answer, which is not a no-route", async () => {
    const { rememberingRoutes, failedRoutes, adapt } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    failedRoutes.clear();
    let searches = 0;
    const planRoute = async (x) => { searches += 1; return x === 1 ? { result: "no-route", reason: "search-limit" } : { result: "no-route" }; };
    const go = rememberingRoutes(planRoute, () => "Slice", () => ({ x: 3222, y: 3218, z: 0 }), () => 0);
    await go(2, 0, 0); await go(2, 0, 0);
    assert.strictEqual(searches, 1, "the no-route is remembered");
    await go(1, 0, 0); await go(1, 0, 0);
    assert.strictEqual(searches, 3, "a search-limit answer is asked again");
    const ctx = adapt({ sdk: { planTravel: () => ({ result: "planned" }) }, actions: { planRoute: async () => ({ result: "planned", sliced: true }) } });
    assert.strictEqual((await ctx.plan(1, 2, 0)).sliced, true, "the adapter prefers the sliced planner");
    const old = adapt({ sdk: { planTravel: () => ({ result: "planned", at: "once" }) }, actions: {} });
    assert.strictEqual((await old.plan(1, 2, 0)).at, "once", "an SDK without it plans at once");
});

test("a destination with no route from two different areas is not searched again from a third (the Tutorial Island bank)", async () => {
    const { rememberingRoutes, deadEnds } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    const who = "dead-end-test";
    let searches = 0, at = { x: 3222, y: 3218, z: 0 };
    const planRoute = async (x, y) => { searches += 1; return x === 3120 ? { result: "no-route" } : { result: "planned", legs: [] }; };
    const go = rememberingRoutes(planRoute, () => who, () => at, () => 1000);
    await go(3120, 3124, 0);
    at = { x: 3100, y: 3250, z: 0 };
    await go(3120, 3124, 0);
    assert.strictEqual(searches, 2, "searched from each of the first two areas");
    at = { x: 2960, y: 3380, z: 0 };
    assert.strictEqual((await go(3120, 3124, 0)).result, "no-route");
    assert.strictEqual(searches, 2, "not searched from a third area");
    assert.strictEqual((await go(3200, 3200, 0)).result, "planned", "other destinations still searched");
    // needs-requirements is not a dead end (a quest may open it).
    const gated = rememberingRoutes(async () => { searches += 1; return { result: "needs-requirements" }; }, () => who + "-q", () => at, () => 1000);
    for (const p of [{ x: 1, y: 1 }, { x: 100, y: 100 }, { x: 300, y: 300 }]) { at = { ...p, z: 0 }; await gated(2900, 3500, 0); }
    assert.strictEqual(deadEnds.get(who + "-q"), undefined);
    deadEnds.delete(who);
});

test("a gate on the way is remembered by region and destination tile, whatever the reach (live: 12-17 s a search)", async () => {
  const { rememberingRoutes, gatedRoutes, GATED_MS } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
  gatedRoutes.clear();
  let searches = 0, t = 1000, at = { x: 3014, y: 3224, z: 0 };
  const plan = async (x) => { searches += 1; return x === 3359 ? { result: "needs-requirements", requirements: ["Shantay pass"] } : { result: "planned" }; };
  const route = rememberingRoutes(plan, () => "Bot G", () => at, () => t);
  assert.equal((await route(3359, 2987, 0, { reach: 2 })).result, "needs-requirements");
  // From the next tile (another 8x8 area), with another reach: not searched again.
  at = { x: 3013, y: 3223, z: 0 };
  assert.equal((await route(3359, 2987, 0, { reach: 4 })).result, "needs-requirements");
  assert.equal((await route(3359, 2987, 0)).result, "needs-requirements");
  assert.equal(searches, 1);
  // Another tile (outside a guild's door, in the same block) is searched; a planned route is never kept; another region, or
  // after GATED_MS, searches again.
  assert.equal((await route(3356, 2990, 0)).result, "planned");
  at = { x: 3300, y: 3100, z: 0 };
  await route(3359, 2987, 0);
  assert.equal(searches, 3);
  at = { x: 3014, y: 3224, z: 0 }; t += GATED_MS + 1;
  await route(3359, 2987, 0, { reach: 9 });
  assert.equal(searches, 4);
  gatedRoutes.clear();
});

test("a remembered gate goes stale when what it asked for changes (a pass bought, a level gained), and a search limit is never remembered", async () => {
    const { rememberingRoutes, rememberingPlans, failedRoutes, gatedRoutes, failedSpent } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    failedRoutes.clear(); gatedRoutes.clear(); failedSpent.clear();
    let searches = 0, bag = "Coins x5", level = 10;
    const needs = [{ name: "Shantay pass", unmet: ["items SHANTAY_PASS=1"] }];
    const planRoute = async () => { searches += 1; return /Shantay pass/.test(bag) ? { result: "planned", legs: [] } : { result: "needs-requirements", needs }; };
    const means = () => ({ items: bag, skills: String(level), quests: "0" });
    const go = rememberingRoutes(planRoute, () => "Gate", () => ({ x: 3300, y: 3120, z: 0 }), () => 1000, undefined, means);
    assert.strictEqual((await go(3304, 3110, 0)).result, "needs-requirements");
    assert.strictEqual((await go(3304, 3110, 0)).result, "needs-requirements");
    assert.strictEqual(searches, 1, "remembered while nothing changed");
    level = 11;
    await go(3304, 3110, 0);
    assert.strictEqual(searches, 1, "a level is not what this gate asked for");
    bag = "Coins x0|Shantay pass x1";
    assert.strictEqual((await go(3304, 3110, 0)).result, "planned", "searched again with the pass");
    assert.strictEqual(searches, 2);
    // The planner at once (no tick slicing): a search the limit stopped is unknown, not a failure to remember.
    let plans = 0;
    const plan = rememberingPlans(() => { plans += 1; return { result: "no-route", reason: "search-limit" }; }, () => "Limit", () => ({ x: 3200, y: 3200, z: 0 }), () => 1000);
    plan(3100, 3100, 0); plan(3100, 3100, 0);
    assert.strictEqual(plans, 2);
    assert.strictEqual(failedRoutes.get("Limit")?.size ?? 0, 0);
});

test("what two characters could not reach is no answer for a third: each one's failed searches are its own", async () => {
    const { rememberingRoutes } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    let clock = 1000;
    const searched = [];
    const traveller = (name, result) => rememberingRoutes(async () => { searched.push(name); clock += 60000; return result; }, () => name, () => ({ x: 3100, y: 3100, z: 0 }), () => clock);
    const [one, two, three] = [traveller("Slow one", { result: "no-route" }), traveller("Slow two", { result: "no-route" }), traveller("Third", { result: "planned", legs: [] })];
    assert.equal((await one(2800, 2800, 0)).result, "no-route");
    assert.equal((await two(2800, 2800, 0)).result, "no-route");
    assert.equal((await three(2800, 2800, 0)).result, "planned");
    await one(2800, 2800, 0);
    assert.deepEqual(searched, ["Slow one", "Slow two", "Third"], "its own failure is remembered");
});

test("a gate remembered for want of a varbit or varp is asked again once that value changes, through the player's own SDK", async () => {
    const { adapt, failedRoutes, gatedRoutes, plannedRoutes } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    for (const [label, name] of [["varbit", "getVarbit"], ["varp", "getVarp"]]) {
        for (const how of ["planRoute", "planTravel"]) {
            failedRoutes.clear(); gatedRoutes.clear(); plannedRoutes.clear();
            let searches = 0; const vars = { 538: 0, 77: 0 };
            const search = () => { searches += 1; return vars[538] === 1 ? { result: "planned", legs: [] } : { result: "needs-requirements", needs: [{ name: "Gate", unmet: [label + " 538=1 (is " + vars[538] + ")"] }] }; };
            const self = {}, read = { self: () => self, location: () => ({ x: 3300, y: 3120, z: 0 }), getPlayer: () => ({ name: label + how }), [name]: id => vars[id] };
            const sdk = { read, queries: { planTravel: search }, actions: how === "planRoute" ? { planRoute: async () => search() } : {} };
            const ctx = adapt({ sdk, params: {}, state: {}, log() {} });
            assert.strictEqual((await ctx.plan(3304, 3110, 0)).result, "needs-requirements");
            vars[77] = 5;
            await ctx.plan(3304, 3110, 0);
            assert.strictEqual(searches, 1, label + " " + how + ": another value is not what this gate asked for");
            vars[538] = 1;
            assert.strictEqual((await ctx.plan(3304, 3110, 0)).result, "planned", label + " " + how + ": the gate is open now");
            assert.strictEqual(searches, 2);
        }
    }
    failedRoutes.clear(); gatedRoutes.clear(); plannedRoutes.clear();
});

test("a gate whose varbit or varp cannot be read is asked again every time; a value of 0 is a value", async () => {
    const { adapt, failedRoutes, gatedRoutes } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    const reads = { missing: undefined, failing: () => { throw new Error("not sent"); }, nothing: () => undefined, zero: () => 0 };
    for (const [label, name] of [["varbit", "getVarbit"], ["varp", "getVarp"]]) for (const how of ["planRoute", "planTravel"]) for (const [kind, value] of Object.entries(reads)) {
        failedRoutes.clear(); gatedRoutes.clear();
        let searches = 0;
        const search = () => { searches += 1; return { result: "needs-requirements", needs: [{ name: "Gate", unmet: [label + " 538=1 (is 0)"] }] }; };
        const self = {}, read = { self: () => self, location: () => ({ x: 3300, y: 3120, z: 0 }), getPlayer: () => ({ name: label + how + kind }), ...(value ? { [name]: value } : {}) };
        const ctx = adapt({ sdk: { read, queries: { planTravel: search }, actions: how === "planRoute" ? { planRoute: async () => search() } : {} }, params: {}, state: {}, log() {} });
        await ctx.plan(3304, 3110, 0); await ctx.plan(3304, 3110, 0);
        assert.strictEqual(searches, kind === "zero" ? 1 : 2, [label, how, kind].join(" "));
    }
    failedRoutes.clear(); gatedRoutes.clear();
});

test("a route already planned from this tile is not searched again for a minute (five banks ranked every decision), and is counted", async () => {
    const { rememberingRoutes, plannedRoutes, PLANNED_MS } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    plannedRoutes.clear();
    let searches = 0, clock = 1000, at = { x: 3222, y: 3218, z: 0 };
    const go = rememberingRoutes(async (x, y) => { searches += 1; return { result: "planned", legs: [{ kind: "walk", tiles: [{ x, y }] }], cost: 10 }; }, () => "Cache", () => at, () => clock);
    const first = await go(3208, 3220, 2, { reach: 2 });
    const again = await go(3208, 3220, 2, { reach: 2 });
    assert.strictEqual(searches, 1);
    assert.deepStrictEqual(again, first);
    assert.strictEqual(go.stats.reused, 1);
    // Other options, another destination, another tile and a minute later are each a new search.
    await go(3208, 3220, 2, { exact: true });
    await go(3092, 3243, 0, { reach: 2 });
    at = { x: 3223, y: 3218, z: 0 };
    await go(3208, 3220, 2, { reach: 2 });
    assert.strictEqual(searches, 4);
    clock += PLANNED_MS + 1;
    await go(3208, 3220, 2, { reach: 2 });
    assert.strictEqual(searches, 5);
    // `avoid` (a transport that just failed) is part of the question, so a re-plan around it is searched.
    await go(3208, 3220, 2, { reach: 2, avoid: ["stairs"] });
    assert.strictEqual(searches, 6);
    // Kept small per player.
    for (let i = 0; i < 100; i++) await go(3000 + i, 3000, 0);
    assert.ok(plannedRoutes.get("Cache").size <= 40);
});

// Live 2026-12-22: Fresh 26 and 30 at Al Kharid's bank, 738 s in one fishing step: five searches for one spot no route leads to (reach 2, 1,
// 4, 3 and the spot itself), each run to the planner's limit in turns with 40 others.
test("a long search that found nothing is not run again for the same place, nor for a nearer reach of it", async () => {
    const { rememberingRoutes } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    let clock = 0, at = { x: 3270, y: 3166, z: 0 }; const asked = [];
    const planner = who => rememberingRoutes(async (x, y, z, o) => { asked.push(who + ">" + x + ":" + (o.reach ?? 1)); clock += x === 3101 ? 150000 : 100; return x === 3101 ? { result: "no-route", reason: "search-limit" } : { result: "planned", legs: [] }; }, () => who, () => at, () => clock);
    const a = planner("Long A");
    assert.strictEqual((await a(3101, 3091, 0, { reach: 3 })).reason, "search-limit");
    for (const o of [{ reach: 3 }, { reach: 2 }, {}, { exact: true }]) assert.strictEqual((await a(3101, 3091, 0, o)).reason, "search-limit", "still said to be unsure");
    at = { x: 3275, y: 3140, z: 0 }; await a(3101, 3091, 0, { reach: 2 });
    assert.deepStrictEqual(asked, ["Long A>3101:3"]);
    await a(3101, 3091, 0, { reach: 4 });
    assert.strictEqual(asked.length, 2, "a wider reach may be reached");
    // Another player looks for itself. From another part of the world it is asked again.
    const b = planner("Long B"), c = planner("Long C");
    await b(3101, 3091, 0, { reach: 4 }); await c(3101, 3091, 0, { reach: 3 }); await c(3101, 3091, 0, { reach: 3 });
    assert.deepStrictEqual(asked.slice(2), ["Long B>3101:4", "Long C>3101:3"]);
    at = { x: 3100, y: 3100, z: 0 }; await c(3101, 3091, 0, { reach: 3 });
    assert.strictEqual(asked.length, 5);
    assert.strictEqual(asked.at(-1), "Long C>3101:3");
    // It is forgotten after a while, and a way round a named door is its own question.
    at = { x: 3270, y: 3166, z: 0 }; await a(3101, 3091, 0, { reach: 2, avoid: ["gate"] });
    assert.strictEqual(asked.at(-1), "Long A>3101:2");
    clock += 31 * 60000; const n = asked.length; await a(3101, 3091, 0, { reach: 2 });
    assert.strictEqual(asked.length, n + 1);
});

test("two spots of one closed-off place do not make the rest of the world a dead end", async () => {
    const { rememberingRoutes, deadEnds } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    let at = { x: 3094, y: 3255, z: 3 }, roof = true;
    const go = rememberingRoutes(async () => (roof ? { result: "no-route" } : { result: "planned", legs: [] }), () => "Roof", () => at, () => 1000);
    await go(3208, 3221, 2); at = { x: 3103, y: 3261, z: 3 }; await go(3208, 3221, 2);
    roof = false; at = { x: 3103, y: 3279, z: 0 };
    assert.strictEqual((await go(3208, 3221, 2)).result, "planned");
    deadEnds.delete("Roof");
});
