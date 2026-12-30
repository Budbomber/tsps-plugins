"use strict";

// One way to call the player SDK on either shape TSPS has had: the flat SDK (sdk.getInventory, ctx.actions.openShop), and the grouped
// one upstream uses since #8118 (sdk.read.getInventory, sdk.queries.worldCycle, sdk.actions.openShop). The player package names a
// method once; this finds it in read, queries, actions or write, else flat. A missing method is undefined, so `typeof x === "function"`
// guards keep working on an SDK that lacks it. Nothing here adds a capability: it looks names up, and remembers failed routes.
const GROUPS = ["read", "queries", "actions", "write"];

// TSPS #8544 moves the four groups under a client group (client.read, ...) and static knowledge to a data group (cache, db, server:
// objectSites, shops, skillMethods, npcClusters), and an old group name may throw naming its new path: every access is guarded.
const DATA = ["cache", "db", "server"];
const at = (owner, key) => { try { return owner?.[key]; } catch { return undefined; } };
const ownersOf = (sdk, group) => [at(at(sdk, "client"), group), at(sdk, group), ...(group === "read" || group === "queries" ? DATA.map(b => at(at(sdk, "data"), b)) : [])];

function lookup(sdk, name, groups = GROUPS) {
    for (const group of groups) {
        for (const owner of ownersOf(sdk, group)) {
            if (owner && typeof owner === "object" && typeof at(owner, name) === "function") return owner[name].bind(owner);
        }
    }
    if (typeof at(sdk, name) === "function") return sdk[name].bind(sdk);
    // The flat SDK named its raw clicks send*: write.useItem was sendUseItem.
    const flat = "send" + name[0].toUpperCase() + name.slice(1);
    return groups.includes("write") && typeof at(sdk, flat) === "function" ? sdk[flat].bind(sdk) : undefined;
}

// A route the planner could not find, remembered by the player for a while (as a player remembers a closed road): the planner's
// failed search (no-route, needs-requirements) blocks the server's event loop for about two seconds on TSPS, and a new session
// would search again (seen live: 2.0-2.2 s each; 15 s between ticks with seven characters). Keyed by player, the 8x8 area it
// starts from and the destination and options; only failures are kept, and only for FAILED_ROUTE_MS. `stats` counts for the result.
const FAILED_ROUTE_MS = 10 * 60 * 1000;
const failedRoutes = new Map(); // player name -> Map(key -> { result, until })
// The planner runs inside the game tick, and a route that does not exist costs about 2 s to prove (seen live). Past
// FAILED_BUDGET_MS of failed searches in FAILED_WINDOW_MS a player searches no more for that window: it answers "no-route" (budget)
// at once, and the step fails and is judged as any unreachable one is. One player's bad turn can no longer freeze the world.
const FAILED_BUDGET_MS = 6000, FAILED_WINDOW_MS = 60 * 1000;
const failedSpent = new Map(); // player name -> [{ at, ms }]
// A destination with no route from two different areas (64x64 regions: two corners of one rooftop are one place) is cut off from everywhere it walks (the Tutorial Island bank at 3120,3124:
// 21 s a search, again from each new area; seen live): not searched again for DEAD_END_MS. Only "no-route" counts, not
// "needs-requirements" (a quest may open it), and not the search limit.
const DEAD_END_MS = 60 * 60 * 1000, DEAD_END_AREAS = 2;
const deadEnds = new Map(); // player name -> Map(destination key -> { areas: Set, until })
function deadEnd(who, dest, now) {
    const known = deadEnds.get(who)?.get(dest);
    return known && known.until > now && known.areas.size >= DEAD_END_AREAS ? known : null;
}
function noteDeadEnd(who, dest, area, result, now) {
    if (result?.result !== "no-route" || result?.reason) return;
    const mine = deadEnds.get(who) ?? new Map();
    const known = mine.get(dest) && mine.get(dest).until > now ? mine.get(dest) : { areas: new Set(), until: 0 };
    known.areas.add(area);
    known.until = now + DEAD_END_MS;
    mine.set(dest, known);
    if (mine.size > 200) mine.delete(mine.keys().next().value);
    deadEnds.set(who, mine);
}
// A search that took LONG_MS and found nothing (no way, or the planner's limit first) is the dearest answer there is: every other player's
// search waits its turn beside it. The same place is not searched for again from the same 64x64 region for LONG_FOR, with that reach or a
// nearer one, by the player it was for, nor by anyone once two found nothing (seen live: five searches of 150 s for one fishing spot
// off the Tutorial Island shore, and the same for each new account). The answer stays what it was: a limit is still "unsure".
const LONG_MS = 15000, LONG_FOR = 30 * 60 * 1000;
const longMisses = new Map(); // region>tile -> { who: Map(player -> reach), result, until }
const reachOf = options => { const { reach, exact, ...rest } = options ?? {}; return Object.keys(rest).length ? null : exact ? 0 : reach ?? 1; };
function longMiss(who, key, reach, now) {
    const known = longMisses.get(key);
    if (!known || reach === null || known.until <= now) return null;
    return (known.who.get(who) ?? -1) >= reach || [...known.who.values()].filter(r => r >= reach).length >= 2 ? known.result : null;
}
function noteLongMiss(who, key, reach, result, took, now) {
    if (reach === null || took < LONG_MS || result?.result !== "no-route") return;
    const known = longMisses.get(key)?.until > now ? longMisses.get(key) : { who: new Map() };
    known.who.set(who, Math.max(reach, known.who.get(who) ?? 0));
    Object.assign(known, { result, until: now + LONG_FOR });
    longMisses.set(key, known);
    if (longMisses.size > 1000) longMisses.delete(longMisses.keys().next().value);
}
// A gate on the way (a toll, a guild door, a quest's boat): "needs-requirements" from one region to one place holds from anywhere
// near and with any reach, so it is kept by the 64x64 region searched from and the destination tile (not a block: a guild's
// block also holds the tiles outside its door), for GATED_MS
// (a bot may meet the requirement later). Live 2026-12-18: each such search took 12-17 s, and a bot searched the same desert
// keepers again from the next tile and the Crafting Guild's silver twice in one step (reach 2, then 4).
const GATED_MS = 30 * 60 * 1000;
// What a gate asked for and this player lacked, by kind (the planner's `needs[].unmet`: "items X=1", "quest X", "varbit ...", else a
// skill), stamped with what the player has of those kinds (`means()`: { items, skills, quests, value(kind, id) }, client reads): a gate
// remembered for want of a pass is asked again once the bag changes, one for want of a level once a level does, one for want of a
// varbit or varp once that one changes, not after the full GATED_MS.
const kindsOf = result => [...new Set((result?.needs ?? []).flatMap(n => n?.unmet ?? []).map(u => /^items /.test(u) ? "items" : /^quest /.test(u) ? "quests" : /^var(bit|p) /.test(u) ? "vars" : "skills"))].sort();
// The varbits and varps a gate asked for, each with its value now; null when one cannot be read (two such answers prove nothing).
function varsOf(result, value) {
    const asked = [...new Set((result.needs ?? []).flatMap(n => n?.unmet ?? []).map(u => /^var(?:bit|p) \d+/.exec(u)?.[0]).filter(Boolean))].sort();
    const now = asked.map(v => value?.(...v.split(" ")) ?? null);
    return now.includes(null) ? null : asked.map((v, i) => v + ":" + now[i]).join(",");
}
// Null: what it asked for cannot be seen, so the answer is not remembered.
function stampOf(result, means) {
    if (result?.result !== "needs-requirements" || typeof means !== "function") return "";
    let m = {}; try { m = means() ?? {}; } catch { m = {}; }
    const kinds = kindsOf(result), vars = kinds.includes("vars") ? varsOf(result, m.value) : "";
    return vars === null ? null : kinds.map(k => k + "=" + (k === "vars" ? vars : m[k] ?? "")).join(";");
}
const fresh = (known, now, means) => Boolean(known && known.until > now && known.stamp !== null && (known.stamp ?? "") === stampOf(known.result, means));
const gatedRoutes = new Map(); // player name -> Map(region>tile -> { result, until })
const gateKey = (from, x, y, z) => (from.x >> 6) + "," + (from.y >> 6) + "," + (from.z ?? 0) + ">" + x + "," + y + "," + (z ?? 0);
function gated(who, from, x, y, z, now, means) {
    const known = gatedRoutes.get(who)?.get(gateKey(from, x, y, z));
    return fresh(known, now, means) ? known.result : null;
}
function noteGated(who, from, x, y, z, result, now, means) {
    if (result?.result !== "needs-requirements") return;
    const mine = gatedRoutes.get(who) ?? new Map();
    mine.set(gateKey(from, x, y, z), { result, until: now + GATED_MS, stamp: stampOf(result, means) });
    if (mine.size > 300) mine.delete(mine.keys().next().value);
    gatedRoutes.set(who, mine);
}
// A route it planned is the same route while it stands on the same tile: kept for PLANNED_MS by the exact start tile, destination and
// options, so ranking the same few banks or keepers at every decision (byRoute) searches each once, not once a decision. Route
// planning was over half of the bots' CPU (profile 2026-12-20). `stats.reused` counts the searches saved.
const PLANNED_MS = 60 * 1000, PLANNED_MOST = 40;
const plannedRoutes = new Map(); // player name -> Map(tile>destination:options -> { result, until })
const plannedKey = (from, x, y, z, options) => !Number.isFinite(from?.x) ? null : from.x + "," + from.y + "," + (from.z ?? 0) + ">" + x + "," + y + "," + (z ?? 0) + ":" + JSON.stringify(options ?? {});
function planned(who, key, now) {
    if (key == null) return null;
    const known = plannedRoutes.get(who)?.get(key);
    return known && known.until > now ? known.result : null;
}
function notePlanned(who, key, result, now) {
    if (result?.result !== "planned" || key == null) return;
    const mine = plannedRoutes.get(who) ?? new Map();
    mine.delete(key);
    mine.set(key, { result, until: now + PLANNED_MS });
    while (mine.size > PLANNED_MOST) mine.delete(mine.keys().next().value);
    plannedRoutes.set(who, mine);
}
function rememberingPlans(plan, who, here, now = Date.now, stats = { searched: 0, failed: 0, remembered: 0, ms: 0 }, budget = FAILED_BUDGET_MS, means = null) {
    const wrapped = (x, y, z, options = {}) => {
        const from = here() ?? {};
        const key = (from.x >> 3) + "," + (from.y >> 3) + "," + (from.z ?? 0) + ">" + x + "," + y + "," + (z ?? 0) + ":" + JSON.stringify(options ?? {});
        const mine = failedRoutes.get(who()) ?? new Map();
        const known = mine.get(key);
        if (fresh(known, now(), means)) { stats.remembered += 1; return known.result; }
        const dest = x + "," + y + "," + (z ?? 0) + ":" + JSON.stringify(options ?? {}), area = (from.x >> 6) + "," + (from.y >> 6);
        if (deadEnd(who(), dest, now())) { stats.remembered += 1; return { result: "no-route" }; }
        const gate = gated(who(), from, x, y, z, now(), means);
        if (gate) { stats.remembered += 1; return gate; }
        const exact = plannedKey(from, x, y, z, options), had = planned(who(), exact, now());
        if (had) { stats.reused = (stats.reused ?? 0) + 1; return had; }
        const spent = (failedSpent.get(who()) ?? []).filter(e => e.at > now() - FAILED_WINDOW_MS);
        failedSpent.set(who(), spent);
        if (spent.reduce((n, e) => n + e.ms, 0) >= budget) { stats.budgeted = (stats.budgeted ?? 0) + 1; return { result: "no-route", reason: "route search budget spent" }; }
        const started = Date.now();
        const result = plan(x, y, z, options);
        stats.searched += 1;
        stats.ms += Date.now() - started;
        notePlanned(who(), exact, result, now());
        // A search its limit stopped is unknown, not a failure: its time counts against the budget, but it is searched again.
        if (result && result.result !== "planned") spent.push({ at: now(), ms: Date.now() - started });
        if (result && result.result !== "planned" && result.reason !== "search-limit") {
            stats.failed += 1;
            noteDeadEnd(who(), dest, area, result, now());
            noteGated(who(), from, x, y, z, result, now(), means);
            mine.set(key, { result, until: now() + FAILED_ROUTE_MS, stamp: stampOf(result, means) });
            if (mine.size > 500) mine.delete(mine.keys().next().value);
            failedRoutes.set(who(), mine);
        }
        return result;
    };
    wrapped.stats = stats;
    return wrapped;
}

// The same memory for a plan spread over game ticks (actions.planRoute, TSPS SDK f59fef132f+): it holds no tick, so no time budget,
// but a route that is not there is still not searched again for a while. `stats.ms` counts its wall time (ticks waited included).
function rememberingRoutes(planRoute, who, here, now = Date.now, stats = { searched: 0, failed: 0, remembered: 0, ms: 0, sliced: true }, means = null) {
    stats ??= { searched: 0, failed: 0, remembered: 0, ms: 0, sliced: true };
    const wrapped = async (x, y, z, options = {}) => {
        const from = here() ?? {};
        const key = (from.x >> 3) + "," + (from.y >> 3) + "," + (from.z ?? 0) + ">" + x + "," + y + "," + (z ?? 0) + ":" + JSON.stringify(options ?? {});
        const mine = failedRoutes.get(who()) ?? new Map();
        const known = mine.get(key);
        if (fresh(known, now(), means)) { stats.remembered += 1; return known.result; }
        const dest = x + "," + y + "," + (z ?? 0) + ":" + JSON.stringify(options ?? {}), area = (from.x >> 6) + "," + (from.y >> 6);
        if (deadEnd(who(), dest, now())) { stats.remembered += 1; return { result: "no-route" }; }
        const gate = gated(who(), from, x, y, z, now(), means);
        if (gate) { stats.remembered += 1; return gate; }
        const exact = plannedKey(from, x, y, z, options), had = planned(who(), exact, now());
        if (had) { stats.reused = (stats.reused ?? 0) + 1; return had; }
        const place = gateKey(from, x, y, z), reach = reachOf(options), long = longMiss(who(), place, reach, now());
        if (long) { stats.remembered += 1; return long; }
        const started = Date.now(), asked = now();
        const result = await planRoute(x, y, z, options);
        noteLongMiss(who(), place, reach, result, Math.max(Date.now() - started, now() - asked), now());
        stats.searched += 1;
        stats.ms += Date.now() - started;
        notePlanned(who(), exact, result, now());
        if (result && result.result !== "planned" && result.reason !== "search-limit") {
            stats.failed += 1;
            // The last few it could not reach, for the result (which destinations fail, from where, and how long each took).
            noteDeadEnd(who(), dest, area, result, now());
            noteGated(who(), from, x, y, z, result, now(), means);
            stats.misses = [...(stats.misses ?? []), (from.x ?? "?") + "," + (from.y ?? "?") + "," + (from.z ?? 0) + ">" + x + "," + y + "," + (z ?? 0) + " " + result.result + " " + (Date.now() - started) + "ms"].slice(-6);
            mine.set(key, { result, until: now() + FAILED_ROUTE_MS, stamp: stampOf(result, means) });
            if (mine.size > 500) mine.delete(mine.keys().next().value);
            failedRoutes.set(who(), mine);
        }
        return result;
    };
    wrapped.stats = stats;
    return wrapped;
}

/** The guide for a quest with two sides (Shield of Arrav): the gang it is in or asked to join (varps 145 and 146), else half of them each, by name. */
function guideOf(key, varp, name) {
    if (key !== "shield_of_arrav") return null;
    const blackArm = varp(146) >= 2 || (varp(145) < 8 && [...String(name)].reduce((n, c) => n + c.charCodeAt(0), 0) % 2 === 0);
    return blackArm ? "SHIELD_OF_ARRAV_BLACK_ARM_GANG" : "SHIELD_OF_ARRAV_PHOENIX_GANG";
}

function adapt(ctx) {
    const raw = ctx.sdk;
    const sdkCache = new Map(), writeCache = new Map(), actionCache = new Map();
    const cached = (map, name, make) => { if (!map.has(name)) map.set(name, make()); return map.get(name); };
    const getSdk = name => cached(sdkCache, name, () => lookup(raw, name));
    const who = () => { try { return getSdk("getPlayer")?.()?.name ?? "?"; } catch { return "?"; } };
    const here = () => { try { const self = getSdk("self")?.(); return getSdk("location")?.(self) ?? null; } catch { return null; } };
    // Planned as the walk goes it: walkTo takes no charter ship unless told to, so neither does a plan (seen live: the way to
    // Keldagrim was looked over along a ship's route, and walked over White Wolf Mountain).
    const asWalked = f => (x, y, z, options = {}) => f(x, y, z, { avoid: ["charter_ships"], ...options });
    const planned = getSdk("planTravel"), plan = planned ? asWalked(planned) : undefined;
    // The bag with each item's options: TSPS's client reads list none (since the inventory is read from its packets), so they come from
    // the item's own data (data.db.item: actions, null for an empty one), as the client's menu does. Looked up once an item.
    const optionsById = new Map();
    const optionsOf = id => { if (!optionsById.has(id)) { let a = null; try { a = lookup(raw, "item", ["read"])?.(id)?.actions ?? null; } catch { a = null; } optionsById.set(id, Array.isArray(a) ? a : null); } return optionsById.get(id); };
    const getInventory = getSdk("getInventory") ? (...args) => { const list = getSdk("getInventory")(...args); return Array.isArray(list) ? list.map(i => i && !i.options && Number.isInteger(i.id) && optionsOf(i.id) ? { ...i, options: optionsOf(i.id) } : i) : list; } : undefined;
    // What it has that a gate may ask for (client reads: the bag and worn items, its levels, its finished quests), read only when a
    // remembered gate is looked up. Items by name, with the count only for coins (a toll): a bag filling with one more log is no new means.
    const read = (name, ...args) => { try { return getSdk(name)?.(...args) ?? null; } catch { return null; } };
    const means = () => ({
        items: [...new Set([...(read("getInventory") ?? []), ...(read("getEquipment") ?? [])].filter(i => i?.name).map(i => /^coins$/i.test(i.name) ? "Coins x" + (i.amount ?? 1) : i.name))].sort().join("|"),
        skills: (read("getSkills") ?? []).map(s => s?.level ?? 0).join(","),
        quests: String((read("getQuestHelper")?.catalog?.quests ?? []).filter(q => /COMPLETE|FINISHED/i.test(q?.status ?? "")).length),
        value: (kind, id) => read(kind === "varp" ? "getVarp" : "getVarbit", Number(id)),
    });
    const planTravel = plan ? rememberingPlans(plan, who, here, undefined, undefined, undefined, means) : undefined;
    // `plan`: the route planner to await. Spread over ticks when the SDK can (actions.planRoute), else the planner at once.
    const planRoute = typeof ctx.actions?.planRoute === "function" ? ctx.actions.planRoute.bind(ctx.actions) : lookup(raw, "planRoute", ["actions"]);
    const route = typeof planRoute === "function" ? rememberingRoutes(asWalked(planRoute), who, here, undefined, undefined, means) : planTravel ? async (...args) => planTravel(...args) : null;
    // `sdk.write.x`: the raw click by that name, where an action of the same name would win the flat lookup (write.interactLoc(x, y,
    // id, option) clicks one loc by its id; actions.interactLoc takes a pattern).
    const writes = new Proxy({}, { get: (_, name) => typeof name === "string" ? cached(writeCache, name, () => lookup(raw, name, ["write"])) : undefined });
    const sdk = new Proxy({}, { get: (_, name) => name === "planTravel" ? planTravel : name === "getInventory" ? getInventory : name === "write" ? writes : typeof name === "string" ? getSdk(name) : undefined });
    // The Quest Helper panel: "open" once a guide was asked for, "shut" after closeGuide. The server holds a guide (some megabytes, 128 at
    // most) for as long as its panel is open, or half an hour. The SDK's own ask does not know it was shut: its first answer after that is
    // "Select a quest before evaluating", and it selects it on the next.
    let panel = null;
    const guided = ask => async (key, options = {}) => {
        const variant = guideOf(key, id => read("getVarp", id) ?? 0, who()), again = panel === "shut", go = () => ask(key, variant ? { variant, ...options } : options);
        panel = "open";
        const answer = await go();
        return again && !answer?.success && /select a quest/i.test(String(answer?.message ?? "")) ? go() : answer;
    };
    // Shuts it, as a player does who is done with a quest. Not when the newest answer is another session's: that is the player's own panel.
    const closeGuide = () => {
        if (panel !== "open") return;
        panel = "shut";
        const { catalog, results = [], error } = read("getQuestHelper") ?? {};
        const newest = [catalog, ...results, error].filter(m => m?.session).reduce((a, m) => !a || (m.tick ?? 0) >= (a.tick ?? 0) ? m : a, null);
        if (String(newest?.session ?? "").startsWith("sdk-")) writes.questHelper?.({ type: "close", protocol: 1, session: newest.session });
    };
    const actions = new Proxy({}, { get: (_, name) => typeof name === "string"
        ? cached(actionCache, name, () => {
            const act = typeof ctx.actions?.[name] === "function" ? ctx.actions[name].bind(ctx.actions) : lookup(raw, name, ["actions"]);
            return name === "questHelper" && act ? guided(act) : act;
        }) : undefined });
    return { ...ctx, sdk, actions, closeGuide, raw, plan: route, routes: route?.stats ?? planTravel?.stats ?? null, grouped: Boolean(at(at(raw, "client"), "read") ?? at(raw, "read")) };
}

module.exports = { adapt, lookup, rememberingPlans, rememberingRoutes, plannedRoutes, PLANNED_MS, failedRoutes, failedSpent, deadEnds, gatedRoutes, GATED_MS, FAILED_ROUTE_MS, FAILED_BUDGET_MS, DEAD_END_MS };
