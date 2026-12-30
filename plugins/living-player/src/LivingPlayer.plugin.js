"use strict";

const { observe } = require("./Observe.LivingPlayer");
const { notebook, store, NOTE, mergeLife } = require("./Memory.LivingPlayer");
const { possessions, remember, rememberShared } = require("./Possessions.LivingPlayer");
const { marketPrice, reserve, purchaseCost, leastCost, cannotPay, buySlots, cashToBank, cashErrand, cashFor, hasTeleportRunes, teleportSupply, questBuy, toldToBuy, travelKit, TRAVEL_MIN_TRIP } = require("./Supplies.LivingPlayer");
const Life = require("./Life.LivingPlayer");
const OWN_BOATS = [19258, 19296, 19334, 19372, 19410]; // sailing_boat_1..5_owned
const BOAT_PORT = 2; // sailing_boat_N_port, so far after it
const Places = require("./Places.LivingPlayer");
const Account = require("./Account.LivingPlayer");
const Activity = require("./Activity.LivingPlayer");
const Banks = require("./Banks.LivingPlayer");
const Fighting = require("./Fighting.LivingPlayer");
const Duel = require("./Duel.LivingPlayer.js");
const Styles = require("./Styles.LivingPlayer");
const Questing = require("./Questing.LivingPlayer");
const Slider = require("./Slider.LivingPlayer");
const Enchanted = require("./Symbol.LivingPlayer");
const Helper = require("./Helper.LivingPlayer");
const Words = require("./Words.LivingPlayer");
const Gear = require("./Gear.LivingPlayer");
const Slayer = require("./Slayer.LivingPlayer");
const Selling = require("./Selling.LivingPlayer");
const Rewards = require("./Rewards.LivingPlayer");
const Objectives = require("./Objectives.LivingPlayer");
const Cooking = require("./Cooking.LivingPlayer");
const Food = require("./Food.LivingPlayer");
const Journal = require("./Journal.LivingPlayer");
const Gathering = require("./Gathering.LivingPlayer");
const Smithing = require("./Smithing.LivingPlayer");
const Goals = require("./Goals.LivingPlayer");
const Agenda = require("./Agenda.LivingPlayer");
const Onboarding = require("./Onboarding.LivingPlayer");
const Census = require("./Census.LivingPlayer");
const Persona = require("./Persona.LivingPlayer");
const Choices = require("./Choices.LivingPlayer");
const Exchange = require("./Exchange.LivingPlayer");
const Inventory = require("./Inventory.LivingPlayer");
const Danger = require("./Danger.LivingPlayer");
const Settings = require("./Settings.LivingPlayer");
const Town = require("./Town.LivingPlayer");
const Window = require("./Window.LivingPlayer");
const Progression = require("./Progression.LivingPlayer");
// What can be played today, registered once (Choices.adapters): adding a quest, monster or skill here makes it choosable.
// Skills come from the activity registry (Registry: every method TSPS lists, bound to a capability that runs), per world, once.
const Registry = require("./Registry.LivingPlayer");
const Production = require("./Production.LivingPlayer");
const Refusal = require("./Refusal.LivingPlayer");
const Interaction = require("./Interaction.LivingPlayer");
const Agility = require("./Agility.LivingPlayer");
const Hunter = require("./Hunter.LivingPlayer");
const Farming = require("./Farming.LivingPlayer");
const Construction = require("./Construction.LivingPlayer");
// The knowledge package's requirements plus what the game has refused it (Refusal): one function per distinct learned set, so the planner's world is reused.
const reqCache = { sig: null, base: null, fn: null };
const reqWith = (base, learned) => {
    const sig = JSON.stringify(Object.entries(learned ?? {}).map(([k, v]) => [k, v.quests]));
    if (reqCache.sig === sig && reqCache.base === base) return reqCache.fn;
    Object.assign(reqCache, { sig, base, fn: Object.keys(learned ?? {}).length ? k => [...new Set([...(base?.(k) ?? []), ...Refusal.questsFor(learned, k)])] : base });
    return reqCache.fn;
};
// The knowledge package's requirements plus the quests TSPS gates a skill behind (read.skillMethods `quests`: Herblore needs Druidic
// Ritual), so the planner does the quest first instead of learning it from a refusal (seen live: a bot trained combat for
// "herblore 3" with Druidic Ritual started and unfinished). One function per world and knowledge base, so reqWith's cache holds.
const gateCache = new WeakMap();
const withGates = (base, world, catalogue) => {
    if (!world || !catalogue) return base;
    const byBase = gateCache.get(world) ?? gateCache.set(world, new Map()).get(world);
    if (byBase.has(base)) return byBase.get(base);
    const keyOf = new Map(catalogue.filter(e => e.family === "quests").map(e => [String(e.name).toLowerCase(), e.key]));
    const gates = new Map();
    const gateOf = k => {
        const skill = /^skills\/(.+)$/.exec(k)?.[1];
        if (!skill) return [];
        // Only the quests every method needs gate the skill (Druidic Ritual); one recipe's own (Sanfew's Zogre Flesh Eaters, ogre
        // arrows' Big Chompy Bird Hunting) gates that recipe alone, never the whole skill.
        if (!gates.has(skill)) { let qs = []; try { const ms = world.methods(skill) ?? []; qs = (ms[0]?.quests ?? []).filter(q => ms.every(m => (m.quests ?? []).includes(q))); } catch { qs = []; }
            gates.set(skill, [...new Set(qs)].map(q => keyOf.get(String(q).toLowerCase())).filter(Boolean)); }
        return gates.get(skill);
    };
    const fn = k => { const own = base?.(k) ?? [], g = gateOf(k); return g.length ? [...new Set([...own, ...g])] : own; };
    byBase.set(base, fn);
    return fn;
};
// Every attackable monster TSPS spawns (World.attackable), for the chooser and the fight picker; the old six-entry table only when the
// SDK cannot list them (owner, 2026-12-20: "why is it hardcoded?? We want variety").
const fightNames = world => { try { const a = world.attackable?.() ?? []; return a.length ? a.map(name => ({ name })) : Fighting.MONSTERS; } catch { return Fighting.MONSTERS; } };
// The fight candidates: each spawned monster with the catalogue's (osrsreboxed) lowest combat level and its Slayer level, which it must have.
// Kept by world and catalogue: the spawns are the world's, so one world's answer is never another's.
const candidateCache = new WeakMap();
/** How many tiles wide a monster stands (TSPS's own facts); one when they do not say. */
const sizeOf = (world, npc) => world.monsters({ npc: npc.id })[0]?.size ?? 1;
const fightCandidates = (world, catalogue, slayer) => {
    const names = fightNames(world);
    if (names === Fighting.MONSTERS || !Array.isArray(catalogue)) return Fighting.MONSTERS;
    const byCatalogue = candidateCache.get(world) ?? candidateCache.set(world, new WeakMap()).get(world);
    if (!byCatalogue.has(catalogue)) {
        const spawned = new Set(names.map(n => n.name)), by = new Map();
        for (const e of catalogue) {
            if (e?.family !== "monsters" || !Array.isArray(e.combat) || !(e.combat[0] > 0)) continue;
            const key = String(e.name).toLowerCase();
            if (!spawned.has(key)) continue;
            const was = by.get(key);
            if (!was || e.combat[0] < was.level) by.set(key, { name: e.name, level: e.combat[0], slayerLevel: e.slayerLevel ?? 1 });
        }
        byCatalogue.set(catalogue, [...by.values()]);
    }
    return byCatalogue.get(catalogue).filter(m => m.slayerLevel <= (slayer ?? 1));
};
// What it counts as a monster's loot when it is in the bag (to sell or bank): the wiki drops (sdk.data.db.drops) it gets at least one kill
// in fifty, bones first, ten at most. Its own tuning, and no limit on what it picks up: that is Fighting.lootOrder and wantsLoot's.
const lootOfFor = world => name => { const d = (world.drops?.({ npc: name }) ?? []).filter(x => !x.tertiary && (x.rarity == null || x.rarity >= 0.02)).map(x => x.name);
    return [...new Set(["Bones", ...d])].slice(0, 10); };
const adapterCache = new WeakMap();
const adaptersFor = world => { if (!adapterCache.has(world)) adapterCache.set(world, Choices.adapters({ gathering: Registry.activities(Registry.forWorld(world)), quests: Questing.QUESTS, monsters: fightNames(world) })); return adapterCache.get(world); };
const { propose } = require("./Decide.LivingPlayer");
const { connect } = require("./Link.LivingPlayer");
const { adapt } = require("./Sdk.LivingPlayer");

// The diary tab's rows (259:2, one per diary, in the order the tab lists them: queries.diaryStates' order) open that diary's journal
// scroll (741: title 2, lines from 4, close 205), as TSPS Journal.AchievementDiaries writes it. The lines are sent before the scroll
// opens; the SDK keeps them (RSPSApp/tsps#8281). Varp 334 is the journal's line count: a shorter journal leaves the longer one's
// later lines in place, so the reader stops at the count, not at the first empty line.
// A journal that did not open leaves the text of the last one read in the widgets, so only an open one with this diary's title counts.
const DIARY_ROWS = (259 << 16) | 2, JOURNAL = 741, JOURNAL_LINES = 334, JOURNAL_CLOSE = 205;
async function readJournals(sdk) {
    const order = [...new Map((sdk.diaryStates?.() ?? []).map(s => [s.diary, s.name])).values()];
    const done = [];
    for (const name of new Set(Objectives.DIARY_TASKS.map(r => r.diary))) {
        const slot = order.findIndex(n => Objectives.norm(n) === Objectives.norm(name));
        if (slot < 0) continue;
        sdk.clickComponentWithOption(DIARY_ROWS, 1, slot, -1);
        const shown = () => Boolean(sdk.isInterfaceOpen?.(JOURNAL)) && Objectives.norm(sdk.getWidgetText((JOURNAL << 16) | 2) ?? "").includes(Objectives.norm(name));
        await sdk.waitForTicks(2);
        for (let t = 0; t < 4 && !shown(); t++) await sdk.waitForTicks(1);
        const mine = shown(), lines = [];
        const count = mine ? Math.min(sdk.getVarp?.(JOURNAL_LINES) ?? 0, 396) : 0;
        for (let i = 0; i < count; i++) lines.push(sdk.getWidgetText((JOURNAL << 16) | (4 + i)) ?? "");
        if (sdk.isInterfaceOpen?.(JOURNAL)) { sdk.clickComponent((JOURNAL << 16) | JOURNAL_CLOSE, 1); await sdk.waitForTicks(1); }
        if (mine) done.push(...Objectives.journalDone(lines, Objectives.DIARY_TASKS.filter(r => r.diary === name)));
    }
    return done;
}
const Sneaking = require("./Sneaking.LivingPlayer");
const Dream = require("./Dream.LivingPlayer");
const World = require("./World.LivingPlayer");
// The world as TSPS defines it, through the SDK (World.LivingPlayer.js): one per SDK, so its static answers are read once.
const worlds = new WeakMap();
const worldOf = ctx => { const key = ctx.raw ?? ctx.sdk; if (!worlds.has(key)) worlds.set(key, World.of(ctx.sdk, ctx.raw?.data)); return worlds.get(key); };

// The knowledge packages this player can use, as contracts (major.minor). Each is optional: a missing or incompatible package turns its
// preview section into { unavailable: "<name>" } and nothing else changes (see Link.LivingPlayer.js and the packages test).
const WANTS = { knowledge: "1.0", combat: "1.0", economy: "1.0", skilling: "1.0" };
let link = null;
const need = name => link?.get(name) ?? null;
const unavailable = name => ({ unavailable: name });

// Whether members content counts for it: the world is a members world (a client rule) and the plan's `members` was not turned off.
const playsMembers = (sdk, params) => params.members !== false && (() => { try { return Boolean(sdk.queries?.membersWorld?.() ?? sdk.membersWorld?.()); } catch { return false; } })();

// One bounded, non-moving child call: walk_to the tile the account already stands on.
async function probeChild(ctx) {
    const here = ctx.sdk.location(ctx.sdk.self());
    try {
        await ctx.runScript("walk_to", { tile: { x: here.x, y: here.y, z: here.z ?? 0 }, tolerance: 2 }, { forMs: 15000 });
        return { id: "walk_to", status: "ok" };
    } catch (error) {
        return { id: "walk_to", status: "failed", error: String(error?.message ?? error).slice(0, 120) };
    }
}

// One shared budget for the character's coins, then for each slot's buy and dream item the way it would get it, by thrift and patience.
function shop(levels, style, observation, persona) {
    const combat = need("combat"), economy = need("economy"), knowledge = need("knowledge");
    const { slots: gear, budget } = combat.equip.shopping(levels, style, { owned: observation.owned, coins: observation.coins, priceOf: economy?.priceOf });
    const coins = observation.coins;
    for (const entry of Object.values(gear)) {
        for (const key of ["buy", "dream"]) {
            const item = entry[key];
            if (!item) continue;
            if (!economy) { item.how = "economy package unavailable"; continue; }
            const { route, reason } = economy.acquire.plan(item.id, item.name, { coins: key === "buy" ? item.price : coins, levels, persona, obtain: knowledge?.route.obtain });
            item.how = route ? route.via + " (" + reason + ")" : reason;
        }
    }
    return { gear, budget };
}

const coinsHeld = sdk => sdk.getInventory().filter(item => /^coins$/i.test(item.name)).reduce((n, item) => n + (item.amount ?? item.count ?? 0), 0);
// Every keeper the map knows, nearest first: a far shop is only tried after the near ones.
// Keepers it learned do not help (closed, not stocked) are skipped until that expires; keepers that served it come first.
// The shore within 3 tiles of a water tile (a fishing spot): where one route that may end that far from it ends. Null if none. One search:
// a search for each tile round it froze a character for its whole run where no way existed, and every other one waiting for the
// planner behind it (new accounts at Al Kharid, 22 Dec: 26 of 40).
async function shoreBeside(plan, at, z) {
    if (typeof plan !== "function") return null;
    try {
        const r = await plan(at.x, at.y, z, { reach: 3 }), end = r?.result === "planned" ? routeEnd(r) : null;
        return end ? { x: end.x, y: end.y, z: end.z ?? z } : null;
    } catch { return null; }
}

// The first of a few fishing spots it can get to, by one search each (within 3 tiles: a spot is in the water): `{ spot, shore, gated, missed }`.
// `gated`: behind a requirement it lacks; `missed`: no way found, or none before the planner's limit (that search is not tried in vain).
async function reachableSpot(plan, spots, most = 3) {
    const out = { spot: null, shore: null, gated: [], missed: [] };
    for (const s of spots.slice(0, most)) {
        let r = null;
        try { r = await plan?.(s.x, s.y, s.z ?? 0, { reach: 3 }); if (r?.result === "no-route" && s.count > 1) r = await plan(s.x, s.y, s.z ?? 0, { reach: 6 }); } catch { r = null; }
        if (r?.result === "needs-requirements") { out.gated.push(s); continue; }
        if (r?.result === "no-route") { out.missed.push(s); continue; }
        const end = r?.result === "planned" ? routeEnd(r) : null;
        return { ...out, spot: s, shore: end ? { x: end.x, y: end.y, z: end.z ?? s.z ?? 0 } : null };
    }
    return out;
}

// Of a few candidates ({ x, y, z, d }), the one the travel planner reaches most simply: a route through a gate, ladder or boat counts
// as twice as far, one through a toll gate three times, and one through a toll it cannot pay not at all (Banks.routeCost). Without the
// planner, the first. Empty when none is reachable; `unsure` on the list when a search was cut short (its limit, the route budget, a
// planner error): then "none" is not known, and the caller must not remember it as unreachable.
async function byRoute(plan, candidates, coins) {
    if (typeof plan !== "function") return candidates;
    const scored = [], dropped = [];
    let unsure = false;
    for (const c of candidates) {
        // A route is at least half its straight-line distance (a diagonal step covers both axes): a keeper that far cannot beat a route
        // already planned, so it is not searched (seen live: by Lumbridge's store, a bot still searched a way to a desert shop
        // past Shantay Pass and a bot one in Morytania, 13-26 s each, needs-requirements).
        if (Number.isFinite(c.d) && scored.some(e => e && Number.isFinite(e.cost) && e.cost <= c.d / 2)) continue;
        let r = null;
        // reach 2: a banker or a furnace is not a tile one stands on; the route ends where a player stands to click it (SDK planTravel
        // reach, TSPS #8278). Without it each such search ran to its cap (seen live: five from Port Sarim, ~75 s).
        try { r = await plan(c.x, c.y, c.z ?? 0, REACH); } catch { r = null; }
        if (!r || (r.result !== "planned" && r.reason)) unsure = true;
        const e = r?.result !== "planned" ? null : { c, cost: Banks.routeCost(c.d ?? 0, r.legs, coins, r.cost) };
        scored.push(e);
        // Why it was left out, for the step's result (seen live: "no range or fire known nearby" with three ranges searched said nothing).
        if (!e || !Number.isFinite(e.cost)) dropped.push({ name: c.name, x: c.x, y: c.y, why: e ? "toll" : !r || r.reason === "search-limit" ? "cut short" : "no-route" + (r.reason ? " " + r.reason : "") });
    }
    const ranked = scored.filter(e => e && Number.isFinite(e.cost)).sort((a, b) => a.cost - b.cost).map(e => e.c);
    if (unsure) ranked.unsure = true;
    Object.defineProperty(ranked, "dropped", { value: dropped, enumerable: false });
    return ranked;
}
// The items to remember as unreachable (30 minutes, Life.unaffordable) after a keeper search found none: this one too, unless the
// search was cut short (byRoute `unsure`), which sets it aside for this decision only.
const unreachableToRemember = (known, item, reach) => reach?.unsure ? [...(known ?? [])] : [...(known ?? []), item];
const REACH = { reach: 2 }, NEXT_TO = { reach: 1 };
const DEADLY_BELOW = 50; // combat level: above it a walk is not checked for monsters on the way it never met (Danger.deadlyWay)
// Where a planned route ends (its last walk tile, or where its last transport lands).
const routeEnd = r => { const leg = r?.legs?.at?.(-1); return leg?.tiles?.at?.(-1) ?? leg?.arrive ?? null; };
// `blocked(tile)`: the map's collision (sdk.read.tileBlocked, static): a wall, a tree or a booth is never a route's end, and proving
// that with a search costs 11-27 s of ticks (seen live: a bot beside a tree, a bot at Al Kharid's booths), so it is skipped.
async function reachableNear(plan, tile, blocked = () => false, beside = false) {
    if (typeof plan !== "function") return tile;
    const z = tile.z ?? 0, ok = async t => { try { return (await plan(t.x, t.y, z))?.result === "planned"; } catch { return true; } };
    const asked = !blocked(tile);
    if (asked && await ok(tile)) return tile;
    // One search that ends within 4 tiles (planTravel reach, TSPS #8278), then, when there is one, a nearer end within 2, instead of a ring of up to 12 tiles around
    // it: where nothing near is reachable each ring tile was a whole search (seen live: a bot aimed behind Varrock East's
    // counter, 14 searches).
    // A thing it stands beside to use (`beside`: a bank booth or chest, not a banker behind one): the tile next to it first. Within 2 or 4 may be the
    // far side of a wall (seen live: Mage, a bot and LpAlkh 1998 came up Lumbridge Castle's north stairs and stopped on the
    // walkway behind the bank, three tiles from the booth: "I can't reach that!").
    // A blocked tile (a banker, a tree) is nearly always reached within 2: that one search answers. When the tile itself was open and had no
    // way there, the widest first: no way within 4 is no way within 2, and each such proof is a whole search the others wait behind.
    const within = async reach => { try { const r = await plan(tile.x, tile.y, z, { reach }), end = r?.result === "planned" ? routeEnd(r) : null; return end ? { ...tile, x: end.x, y: end.y, z: end.z ?? z } : null; } catch { return null; } };
    const next = beside ? await within(1) : null;
    if (next) return next;
    if (!asked) return await within(2) ?? await within(4) ?? tile;
    const wide = await within(4);
    return wide ? await within(2) ?? wide : tile;
}
// A shop that pays more (a fishing shop for the catch) is worth a walk only so far past the nearest general store, which buys
// anything: no more than WORTH_THE_WALK tiles further (seen live: with Port Sarim's Gerrant set aside, a bot searched routes
// to two desert fish shops, 17-19 s each, to sell 24 shrimps a store nearby took for 59 coins).
const WORTH_THE_WALK = 100;
// Shopping for better gear, as one thing it tried: a purchase that failed rests it (Places.avoid), and it goes and fights in what it has.
const GEAR_SHOPPING = { shop: Places.key("gear", 0, 0, "any shop"), ge: Places.key("gear", 0, 0, "the exchange") };
const worthTheWalk = (keepers, stores, here) => {
    const near = Math.min(...stores.map(a => Math.abs(a.x - here.x) + Math.abs(a.y - here.y)));
    return Number.isFinite(near) ? keepers.filter(k => k.d <= near + WORTH_THE_WALK) : keepers;
};
// The keepers it passed over for a general store, nearest first: tried after the general stores when they bought nothing (a general
// store pays nothing for a feather; seen live: Roofer carried 185 feathers, tried two general stores and went back to chickens).
const furtherKeepers = (all, near, limit = 2) => all.filter(k => !near.includes(k)).sort((a, b) => (a.d ?? 0) - (b.d ?? 0)).slice(0, limit);
const nearestByRoute = async (plan, candidates, coins) => (await byRoute(plan, candidates, coins))[0] ?? null;

// Whether the game said it could not reach something since chat serial `since` (a game message, as the player reads it).
// A click on something it cannot reach answers "I can't reach that!" at once, but the server's walk-to-interact task stays busy for about
// 30 ticks, so the SDK's click waits that out (live, bud 2026-12-17: 15-18 s stands before every fenced cow, wheat field and gate). A player
// sees the message and walks round at once: the click returns as failed (`cant_reach`) the tick the message arrives, and the caller walks.
const REACH_CLICKS = ["interactLoc", "interactNpc", "useItemOnLoc", "useItemOnNpc", "pickupItem", "attack", "talkTo", "gather", "openShop", "openBank"];
// While it is leaving because something attacks it (Danger), no new click goes out: the step ends and it walks away.
const STOPPABLE = [...REACH_CLICKS, "walkTo", "makeFromMenu", "withdrawItem", "eatFood"];
// Click the coin pouch stack's Open-all (the item's own option, as a player's click) and wait for the coins; how many it opened.
async function openPouchesNow(sdk, wait) {
    const p = Rewards.pouches(sdk.getInventory());
    if (!p) return "none";
    sdk.useItem(p.slot, p.option);
    for (let i = 0; i < (wait ? 4 : 3); i++) { await sdk.waitForTicks(1); if (!Rewards.pouches(sdk.getInventory())) return "opened " + p.count; }
    const left = Rewards.pouches(sdk.getInventory());
    return left && left.count >= p.count ? "not opened (" + p.count + ")" : "opened " + (p.count - (left?.count ?? 0));
}
// The first of these NPCs (nearest first) that the bot can walk into reach of, or null when none is or the client cannot tell.
function reachableFirst(sdk, npcs) {
    if (!npcs.length || typeof sdk.canReachEntity !== "function" || typeof sdk.npcsNear !== "function") return null;
    try {
        const me = sdk.self();
        const handles = new Map((sdk.npcsNear(me, 16) ?? []).map(h => [sdk.index(h), h]));
        return npcs.find(n => handles.has(n.index) && sdk.canReachEntity(me, handles.get(n.index))) ?? null;
    } catch { return null; }
}
function reachableTarget(sdk, kind, target, option) {
    if (!(target instanceof RegExp) && typeof target !== "string") return target;
    try {
        const re = target instanceof RegExp ? target : new RegExp("^" + String(target).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
        const offers = e => !option || (e.options ?? e.actions ?? []).some(o => String(o).toLowerCase() === String(option).toLowerCase());
        const me = sdk.self();
        if (kind === "loc") {
            const near = (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).filter(l => re.test(l.name ?? "") && offers(l)).sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)).slice(0, 6);
            if (near.length < 2 || typeof sdk.canReachObject !== "function") return target;
            return near.find(l => sdk.canReachObject(me, l)) ?? target;
        }
        const near = (sdk.getNearbyNpcs?.({ radius: 15 }) ?? []).filter(n => re.test(n.name ?? "") && offers(n)).sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)).slice(0, 6);
        if (near.length < 2 || typeof sdk.canReachEntity !== "function" || typeof sdk.npcsNear !== "function") return target;
        const handles = new Map((sdk.npcsNear(me, 16) ?? []).map(h => [sdk.index(h), h]));
        return near.find(n => handles.has(n.index) && sdk.canReachEntity(me, handles.get(n.index))) ?? target;
    } catch { return target; }
}

// Each character clicks at its own pace: now and then a tick later than it could (a player glancing away), more often the less attentive
// it is, so living players near each other do not all click on the same tick. Pure: `rand` is injectable for tests. Ticks to wait.
function clickJitter(persona, rand = Math.random) {
    const attention = Math.max(0, Math.min(100, persona?.attention ?? 50));
    const rate = 0.08 + (100 - attention) / 100 * 0.22;
    return () => { const r = rand(); return r < rate * 0.25 ? 2 : r < rate ? 1 : 0; };
}

// The pause before the next thing it does: 1 to 3 ticks, as a player reacts a tick or two after the last thing ended (RSProx recording
// 371: the next attack 1 to 3 ticks after the chicken died). Mostly 1 for an attentive character, more often 2 or 3 for a dreamy one.
// Stagger initial journal scans without sharing any state across accounts.
function openingDelay(name) {
    let bucket = 0;
    for (const ch of String(name)) bucket = (bucket * 31 + ch.charCodeAt(0)) % 12;
    return bucket;
}
function stepGap(persona, rand = Math.random) {
    const attention = Math.max(0, Math.min(100, persona?.attention ?? 50));
    const slow = 0.15 + (100 - attention) / 100 * 0.35, r = rand();
    return r < slow * 0.3 ? 3 : r < slow ? 2 : 1;
}

async function tryBarrier({ sdk, actions, target, triedDoors, places, result, failed, talkOn = null, maze = false, door = null }) {
    const near = () => sdk.getNearbyLocs({ radius: maze ? 12 : 6 });
    door ??= Places.blockingDoor(near(), sdk.location(sdk.self()), target, triedDoors, { maze });
    if (!door) return false;
    triedDoors.add([door.x, door.y, door.z ?? 0].join(","));
    const key = Places.key("door", door.x, door.y, String(door.z ?? 0));
    if (Date.now() - (places[key]?.lastFail ?? 0) < 60000) return false;
    const stood = sdk.location(sdk.self());
    let since = lastSerial(sdk), opened = await actions.interactLoc(door, "Open", { timeoutTicks: 15 });
    await sdk.waitForTicks(2);
    // A door with a puzzle on it: solved, it is unlocked, and the next click goes through.
    if (await Questing.answerRow({ sdk })) { since = lastSerial(sdk); opened = await actions.interactLoc(door, "Open", { timeoutTicks: 15 }); await sdk.waitForTicks(2); }
    // A door that asks first (the banquet hall of Black Knights' Fortress): answered with the step's own words, then it lets through.
    const asked = Boolean(talkOn && sdk.getDialog?.());
    if (asked) await talkOn();
    // A yes may fade the screen and move the player a few ticks on (Fight Arena's "Return to the arena?", seen live).
    const moved = () => { const at = sdk.location(sdk.self()); return at.x !== stood.x || at.y !== stood.y; };
    for (let t = 0; asked && !moved() && t < 10; t++) await sdk.waitForTicks(1);
    const now = sdk.location(sdk.self()), crossed = asked && (now.x !== stood.x || now.y !== stood.y);
    result.doors = [...(result.doors ?? []), door.x + "," + door.y];
    // One that lets the player through and shuts behind them (Ernest the Chicken's maze): moved, and nothing said it is locked.
    const refused = (sdk.getChat?.({ limit: 10 }) ?? []).some(m => (m.serial ?? 0) > since && /locked|won't (?:open|budge)|can't (?:open|reach|go)/i.test(m.text ?? ""));
    const through = maze && Boolean(opened?.success) && moved() && !refused;
    // Or a wall that takes them across and is shut again (Elemental Workshop's odd wall, seen live: its other leaf took them back out):
    // the door lies between where it stood and the target, and no longer once it has moved.
    const beyond = p => (p.x - door.x) * (target.x - door.x) + (p.y - door.y) * (target.y - door.y) > 0;
    const across = Boolean(target && opened?.success) && !refused && !beyond(stood) && beyond(now);
    const changed = crossed || through || across || !!opened?.success && !Places.guildDenial(sdk.getChat?.({ limit: 10 }) ?? [], since)
        && !near().some(l => l.x === door.x && l.y === door.y && (l.z ?? 0) === (door.z ?? 0)
            && (l.options ?? l.actions ?? []).some(o => /^open$/i.test(o)));
    if (!changed) failed(key);
    return changed;
}

/**
 * A maze of doors the planner knows no way through (Ernest the Chicken's levers): the doors it can click from here, the one nearest the
 * goal first, each once, until the goal itself can be clicked. `rest` is tryBarrier's. Whether it got there.
 */
const MAZE_DOORS = 12, MAZE_VIEW = 20;
async function throughMaze({ sdk, target, triedDoors, ...rest }) {
    const reach = l => { try { return sdk.canReachObject?.(sdk.self(), l) === true; } catch { return false; } };
    const inView = () => sdk.getNearbyLocs?.({ radius: MAZE_VIEW }) ?? [];
    const there = () => { const it = target.id == null ? null : inView().find(l => l.x === target.x && l.y === target.y && l.id === target.id); return Boolean(it) && reach(it); };
    for (let n = 0; n < MAZE_DOORS && !there(); n++) {
        const door = Places.mazeDoor(inView(), sdk.location(sdk.self()), target, triedDoors, reach);
        if (!door) return false;
        await tryBarrier({ sdk, target, triedDoors, ...rest, maze: true, door });
    }
    return there();
}

/**
 * An NPC without the option wanted. One that shows nothing at all to click stands where it cannot be spoken to from here (Fight
 * Arena's Sammy, seen from outside the arena: 160 tries, seen live): the door between is opened. One with other options is not.
 */
async function behindDoor({ npc, wanted, openBarrier }) {
    const shown = npc.options ?? [];
    if (!shown.some(o => !/^(examine|walk)/i.test(o)) && await openBarrier(npc)) return { success: true, message: "through the door to " + npc.name };
    return { success: false, message: "no " + wanted + " on " + npc.name + " (" + (shown.join(", ") || "no options") + ")" };
}

const BACK_VIEW = 24; // the way it came lies as far off as it walked since
const FAR_VIEW = 30;  // with nothing to cross near it: as far as it sees
/**
 * Clicks across the obstacle in view on the way to `target` (Places.obstacle), each once a step; whether it took the player anywhere.
 * `back`: with none on the way, the one it came over. `keep`: what the step has it carry, used on one its click does not move it over.
 */
async function pastObstacle({ sdk, actions, target, tried, result, talkOn = null, back = false, keep = [] }) {
    const from = sdk.location(sdk.self());
    const seen = radius => Places.obstacle(sdk.getNearbyLocs?.({ radius }) ?? [], from, target, tried, { back });
    const it = back ? seen(BACK_VIEW) : seen(15) ?? seen(FAR_VIEW);
    if (!it) return false;
    tried.add([it.x, it.y, it.z ?? 0].join(","));
    (result.obstacles ??= []).push((it.name ?? it.id) + "@" + it.x + "," + it.y);
    await actions.interactLoc(it, Places.acrossOption(it), { timeoutTicks: 30 });
    await sdk.waitForTicks(4);
    if (talkOn && sdk.getDialog?.()) await talkOn();
    if (await isAcross({ sdk, it, from, target })) return true;
    for (const item of Questing.carriedFor(keep, sdk.getInventory?.() ?? [])) {
        await actions.useItemOnLoc(item, it, { timeoutTicks: 20 });
        await sdk.waitForTicks(4);
        if (talkOn && sdk.getDialog?.()) await talkOn();
        if (await isAcross({ sdk, it, from, target })) return true;
    }
    return false;
}
/** Whether it is over the obstacle `it`, clicked from `from`, not only beside it: no longer on that side of it. */
async function isAcross({ sdk, it, from, target }) {
    const now = sdk.location(sdk.self()), side = p => Math.sign((p.x - it.x) * (target.x - it.x) + (p.y - it.y) * (target.y - it.y));
    if ((now.z ?? 0) !== (from.z ?? 0) || side(now) !== side(from) || Math.max(Math.abs(now.x - it.x), Math.abs(now.y - it.y)) > 6) return true;
    // On its far edge (Gu'Tanoth's gap is clicked by the edge it lands on): across when the route planner knows no way back.
    if (typeof sdk.routeExists !== "function" || (now.x === from.x && now.y === from.y)) return false;
    let way;
    for (let t = 0; t < 10 && (way = sdk.routeExists(sdk.self(), { x: from.x, y: from.y, z: from.z ?? 0 })) === undefined; t++) await sdk.waitForTicks(1);
    return way === false;
}

/**
 * A walk that stuck on its planned way: the boulder ahead mined or pushed off it (Places.inTheWay), each once a step. The planner knows
 * the map, not what stands in a player's own copy of it (Tale of the Righteous's cave, seen live). Whether it is gone.
 */
async function clearWay({ sdk, actions, walk, tried, result }) {
    const to = Places.stuckAt(walk);
    const it = to && Places.inTheWay(sdk.getNearbyLocs?.({ radius: 15 }) ?? [], sdk.location(sdk.self()), to, tried);
    if (!it) return false;
    tried.add([it.x, it.y, it.z ?? 0].join(","));
    (result.obstacles ??= []).push((it.name ?? it.id) + "@" + it.x + "," + it.y);
    await actions.interactLoc(it, Places.clearOption(it), { timeoutTicks: 30 });
    const stands = () => (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).some(l => l.id === it.id && l.x === it.x && l.y === it.y);
    for (let t = 0; t < 12 && stands(); t++) await sdk.waitForTicks(1);
    return !stands();
}

const HOPS_MOST = 30, JUMP_TO = /^jump[- ]to$/i;
/**
 * Over rocks that offer "Jump-To" until `target` can be clicked: from each rock every other once, those it has not stood on first, the
 * nearest first. Whether it got there; `result.hops` counts its landings.
 */
async function overRocks({ sdk, actions, target, result }) {
    const key = l => l.x + "," + l.y, me = () => sdk.location(sdk.self());
    const there = () => { try { return sdk.canReachObject?.(sdk.self(), target) === true; } catch { return false; } };
    const tried = new Set(), stood = new Set();
    let on = key(me());
    for (let i = 0; i < HOPS_MOST; i++) {
        if (i && there()) return true;
        const at = me(), far = l => Math.hypot(l.x - at.x, l.y - at.y);
        stood.add(key(at));
        const rock = (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).filter(l => (l.options ?? []).some(o => JUMP_TO.test(o ?? "")) && key(l) !== key(at) && !tried.has(on + ">" + key(l)))
            .sort((a, b) => stood.has(key(a)) - stood.has(key(b)) || far(a) - far(b))[0];
        if (!rock) return false;
        tried.add(on + ">" + key(rock));
        await actions.interactLoc(rock, rock.options.find(o => JUMP_TO.test(o ?? "")), { timeoutTicks: 15 });
        await sdk.waitForTicks(3);
        const now = me();
        if (Math.max(Math.abs(now.x - rock.x), Math.abs(now.y - rock.y)) <= 2 && key(now) !== key(at)) { on = key(rock); stood.add(on); result.hops = (result.hops ?? 0) + 1; }
    }
    return there();
}

// Close to a thing but on the wrong side of a wall (seen live: Fight Arena's chest, the Wizards' Tower staircase, Sir Vyvin's
// cupboard): the planner counts within one tile as arrived, whatever stands between. When the client's own route finder says the thing
// cannot be clicked from here, a tile beside it that is reached through a door (or another transport) is on its other side: it walks to
// that very tile. A tile reached without one is on this side, where the click has just failed.
// Two tries that lead nowhere end it: a side with no way, or a walk that stopped at a locked door (every side is behind the same one).
const BESIDE = [[0, 1], [1, 0], [0, -1], [-1, 0], [2, 0], [0, 2], [2, 1], [1, 2], [3, 0], [0, 3], [-1, 1]];
const NO_WAY_ROUND = 2;
async function otherSide({ sdk, actions, plan, target, result }) {
    if (!target || typeof plan !== "function") return false;
    const z = target.z ?? 0;
    const canClick = () => {
        try { return target.index != null ? Boolean(reachableFirst(sdk, [target])) : sdk.canReachObject?.(sdk.self(), target) === true; } catch { return false; }
    };
    const shut = t => { try { return sdk.tileBlocked?.(sdk.self(), t) === true; } catch { return false; } };
    // An item on the ground (it has no menu of its own): the object rule says nothing of it. A tile beside it with no wall between, however
    // the way there goes: a door that stands open is no door on the route (The Giant Dwarf's left boot).
    if (target.index == null && target.type == null && !target.options && typeof sdk.projectileClear === "function") {
        const at = sdk.location(sdk.self()), open = t => { try { return sdk.projectileClear(sdk.self(), t, { x: target.x, y: target.y, z }) === true; } catch { return false; } };
        if (Math.max(Math.abs(at.x - target.x), Math.abs(at.y - target.y)) <= 1 && open(at)) return false;
        let lost = 0;
        for (const [dx, dy] of BESIDE.slice(0, 4)) {
            const t = { x: target.x + dx, y: target.y + dy, z };
            if (shut(t) || !open(t)) continue;
            const walked = (await plan(t.x, t.y, z, { reach: 0 }).catch(() => null))?.result === "planned" && await actions.walkTo(t.x, t.y, 0, { z, run: true, timeoutTicks: 200 });
            if (walked?.success) { result.otherSide = (target.name ?? "it") + "@" + target.x + "," + target.y + " from " + t.x + "," + t.y; return true; }
            if (++lost >= NO_WAY_ROUND) return false;
        }
        return false;
    }
    if (canClick()) return false;
    // A door's two sides, by the edge of its tile it stands on: once the walk has gone through, that was the click (Holy Grail's whistle room).
    const past = t => [t.x < target.x, t.y > target.y, t.x > target.x, t.y < target.y][target.orientation & 3], leaf = target.type === 0 && /\b(?:door|gate)\b/i.test(target.name ?? "");
    // Or by the route itself, which went through it or its other leaf: one standing open is turned, and its edge says nothing (Temple of Ikov).
    const by = route => (route.legs ?? []).some(l => l.kind === "transport" && [l.transport?.object ?? l.arrive].some(d => d && (d.z ?? 0) === z && Math.max(Math.abs(d.x - target.x), Math.abs(d.y - target.y)) <= 1));
    const from = sdk.location(sdk.self());
    let none = 0;
    for (const [dx, dy] of BESIDE) {
        const t = { x: target.x + dx, y: target.y + dy, z };
        if (shut(t)) continue;
        const route = await plan(t.x, t.y, z, { reach: 0 }).catch(() => null);
        if (route?.result !== "planned") { if (++none >= NO_WAY_ROUND) return false; continue; }
        if (!(route.legs ?? []).some(l => l.kind === "transport")) continue;
        const walked = await actions.walkTo(t.x, t.y, 0, { z, run: true, timeoutTicks: 200 });
        if (walked?.success && leaf && (past(from) !== past(t) || by(route))) { result.otherSide = "through " + target.name; return "through"; }
        if (walked?.success && canClick()) {
            result.otherSide = (target.name ?? "it") + "@" + target.x + "," + target.y + " from " + t.x + "," + t.y;
            return true;
        }
        if (!walked?.success && ++none >= NO_WAY_ROUND) return false;
    }
    return false;
}

function reachOrWalk(actions, sdk, stop = () => null, jitter = () => 0) {
    if (!actions || actions.__reach) return actions;
    // The SDK's actions use private fields: every other method is called on the real object (a Proxy that binds), never on a copy.
    const own = { __reach: true };
    for (const name of STOPPABLE) {
        if (typeof actions[name] !== "function") continue;
        if (!REACH_CLICKS.includes(name)) { own[name] = async (...args) => { if (stop()) return { success: false, reason: "fleeing", message: stop() }; const j = jitter(name); if (j) await sdk.waitForTicks(j); return actions[name](...args); }; continue; }
        own[name] = async (...args) => {
            if (stop()) return { success: false, reason: "fleeing", message: stop() };
            const j = jitter(name);
            if (j) await sdk.waitForTicks(j);
            // A target named by pattern: the nearest one it can walk to, not the nearest in a straight line (the SDK's pick ignores fences;
            // seen live, bud clicked a cow and wheat behind fences). sdk.canReachObject / canReachEntity are rule reads.
            if (name === "interactLoc") args[0] = reachableTarget(sdk, "loc", args[0], args[1]);
            else if (name === "interactNpc") args[0] = reachableTarget(sdk, "npc", args[0], args[1]);
            else if (name === "attack") args[0] = reachableTarget(sdk, "npc", args[0], "Attack");
            else if (name === "openShop" && args[0] != null) args[0] = reachableTarget(sdk, "npc", args[0], "Trade");
            else if (name === "gather") args[0] = reachableTarget(sdk, args[2]?.npc ? "npc" : "loc", args[0], args[1]);
            // A click may be delayed by jitter. Resolve the same NPC again before dispatch.
            if ((name === "attack" || (name === "interactNpc" && /^attack$/i.test(args[1]))) && args[0]?.index != null) {
                const old = args[0];
                const seen = sdk.getNearbyNpcs({ radius: 15 }), fresh = seen.find(n => n.index === old.index && n.id === old.id && n.name === old.name);
                if (!fresh || !(fresh.options ?? []).some(o => /^attack$/i.test(o))
                    || !Fighting.attackable(sdk, [fresh])) return { success: false, reason: "cant_reach", target: old };
                // Somebody else's fight (Questing.mayEngage: multi is anybody's): no door leads to it, another target does.
                if (!Questing.mayEngage({ sdk, npc: fresh, seen: [fresh] })) return name === "attack" ? { success: false, reason: "cant_reach", target: old } : { success: false, reason: "taken", message: "Someone else is fighting that.", target: old };
                args[0] = fresh;
            }
            const since = lastSerial(sdk);
            let done = false;
            // An attack counts as begun by the SDK the tick its target is set, before the game's answer: a refusal that follows ("I can't
            // reach that!", "I'm already under attack.", "Someone else is fighting that.") makes it a failed click (seen live: RouteProbe
            // attacked an imp while a bear hit it, success with "I'm already under attack.").
            const click = Promise.resolve(actions[name](...args)).then(async r => {
                if ((name === "attack" || (name === "interactNpc" && /^attack$/i.test(args[1]))) && r?.success) { await sdk.waitForTicks(1); const no = refusedFight(sdk, since); if (no) r = { ...r, success: false, reason: /reach/i.test(no) ? "cant_reach" : "refused", message: no }; }
                done = true; return r;
            });
            click.catch(() => {});
            const watch = (async () => {
                for (let t = 0; t < 60 && !done; t++) {
                    await sdk.waitForTicks(1);
                    if (!done && cannotReach(sdk, since)) return { success: false, reason: "cant_reach", message: "I can't reach that!" };
                }
                return click;
            })();
            return Promise.race([click, watch]);
        };
    }
    return new Proxy(actions, { get: (target, key) => key in own ? own[key] : (typeof target[key] === "function" ? target[key].bind(target) : target[key]) });
}
const refusedFight = (sdk, since) => World.gameSays(sdk, 10).find(m => (m.serial ?? 0) > since && /can't reach that|already under attack|someone else is fighting|not in a multi/i.test(m.text ?? ""))?.text ?? null;
const cannotReach = (sdk, since) => World.gameSays(sdk, 10).some(m => (m.serial ?? 0) > since && /can't reach that/i.test(m.text ?? ""));
const noRoom = (sdk, since) => Questing.toldNoRoom(World.gameSays(sdk, 10), since) || World.gameSays(sdk, 10).some(m => (m.serial ?? 0) > since && /don.t have (enough )?(room|space)|inventory is (too )?full|not enough (inventory )?space/i.test(m.text ?? ""));
const lastSerial = sdk => (sdk.getChat?.({ limit: 1 }) ?? []).at(-1)?.serial ?? 0;
const recentMessages = (sdk, since) => World.gameSays(sdk, 10).filter(m => (m.serial ?? 0) > since).map(m => String(m.text ?? "").slice(0, 60)).slice(-4);

// All it was told while it did the step: in the boxes it clicked through (`said`) and by the game in the chat box since the step began.
const saidInStep = (sdk, { said, chatFrom } = {}) => [said ?? [], World.gameSays(sdk, 20).filter(m => (m.serial ?? 0) > (chatFrom ?? Infinity)).map(m => String(m.text ?? "").replace(/<[^>]*>/g, ""))].flat().join(" ");

// Death's Office: Death and his portal are in view (a player knows where they are after dying).
const inDeathsOffice = sdk => Boolean(sdk.findNearbyNpc?.(/^death$/i)) && Boolean(sdk.findNearbyLoc?.(/^portal$/i));

// Leave Death's Office as a player does: hear what Death has to say (the first death keeps a player until every topic is heard; a heard
// topic is struck through), say "I think I'm done here.", then use the portal. Bounded; returns whether it got out.
async function leaveDeathsOffice(sdk, actions) {
    let talked = 0;
    for (let i = 0; i < 80 && inDeathsOffice(sdk); i++) {
        const d = sdk.getDialog?.();
        if (d?.kind === "options") {
            const options = d.options ?? [];
            const fresh = options.find(o => !/<str>/i.test(o) && !/done here/i.test(o));
            const done = options.find(o => /done here/i.test(o));
            sdk.clickDialogByText(String(fresh ?? done ?? options[0]).replace(/<[^>]*>/g, ""));
        } else if (d) sdk.continueDialog();
        else if (i % 6 === 0) { await actions.interactLoc(/^portal$/i, "Use", { timeoutTicks: 8 }); }
        else if (i % 6 === 3 && talked < 6) { talked += 1; await actions.interactNpc?.(/^death$/i, "Talk-to"); }
        await sdk.waitForTicks(1);
    }
    return !inDeathsOffice(sdk);
}

// The bank to walk to: the nearest one this character may use that the travel planner can reach. Banks are what TSPS places and
// spawns (Banks.banksToTry: booths, chests, every NPC offering Bank, and with `kinds` "deposit" the deposit boxes), as a player knows
// them from the world map; a gated one (a quest's town) is one the planner cannot route to, and one that failed is remembered (Places).
// { x, y, z, name, kind, k } or null. `missed` collects the keys of banks with no way there at all (no-route, not a search limit), for
// the caller to note in Places, which is saved: the next search, also after a restart, skips them (seen live: a bot by the
// Lumbridge Swamp coal searched 13 s for the Tutorial Island bank again). The bank's 16x16 block is noted too: the island has several
// booths, and after one was noted a bot searched the next (3122,3124, 20 s).
const BANK_SEARCHES = 8, BANK_SEARCH_MS = 1500;
async function nearestBank(world, plan, here, { places = {}, now = 0, wilderness = false, radius = Infinity, coins, kinds = ["bank"], missed = [] } = {}) {
    const route = async (x, y, z, reach) => { try { return await plan(x, y, z, reach); } catch { return null; } };
    const canPlan = typeof plan === "function";
    // Banks up the stairs count too (Lumbridge Castle's is on floor 2): walks take stairs (walkTile). A climb counts as a little
    // further (PLANE_COST); a route through a gate, ladder or boat as further, one through a toll it cannot pay not at all (Banks.routeCost).
    const scored = [];
    // Five searches as a rule; with none of them a way there, up to BANK_SEARCHES in all (audit 2026-12-20: five gated banks hid a
    // reachable sixth and the character was called stranded). Candidates left unsearched are reported (`missed.more`), so the
    // caller knows "none found yet" from "there is none".
    let searched = 0, left = 0, noWay = 0, locks = null, locked = 0;
    const began = Date.now();
    for (const b of Banks.banksToTry({ world, here: World.surface(here), kinds, places, now, wilderness, radius, planes: true }).filter(b => !Places.avoid(places, Places.cutKey(b.x, b.y), now))) {
        if (!canPlan) { if (scored.length < 5) scored.push({ b, cost: b.d }); continue; }
        // Nearest first: once a planned bank costs no more than the next one's straight-line distance, no route to it can win (live
        // 2026-12-18: a bot by Lumbridge still searched 107 s for a way to the Tutorial Island bank). The straight line alone
        // (`flat`): the climb's weight in `d` is not a lower bound, and it hid a cheaper bank upstairs.
        if (scored.some(e => e && e.cost <= (b.flat ?? b.d))) break;
        // No way to any of them, as from an island or a cave whose nearest banks are other caves': each answers at once, so it goes on.
        const cutOff = searched > 0 && noWay === searched && Date.now() - began < BANK_SEARCH_MS;
        if (!cutOff && searched >= (scored.some(Boolean) ? 5 : BANK_SEARCHES)) { left++; continue; }
        searched++;
        // A booth or chest is used from the tile beside it: two tiles off may be over a wall (the Crafting Guild's, from outside).
        const r = await route(b.x, b.y, b.z, b.loc ? NEXT_TO : REACH);
        if (r?.result === "no-route" && !r.reason) noWay++;
        // The lock every way so far has in common (`locks`): underground, one on all of them is the way out itself (Legends' Quest's Ancient Gate).
        if (r?.result === "needs-requirements") { const mine = (r.needs ?? []).map(n => n.menu); locks = locks ? locks.filter(m => mine.includes(m)) : mine; locked++; }
        if (r?.result === "no-route" && !r.reason) missed.push(...(b.k ? [b.k] : []), Places.cutKey(b.x, b.y));
        // Past a requirement it does not meet: this bank is out (by its own key, floor and all), so the next search moves on.
        else if (r?.result === "needs-requirements" && b.k) missed.push(b.k);
        scored.push(r?.result !== "planned" ? null : { b, cost: Banks.routeCost(b.d, r.legs, coins, r.cost) });
    }
    if (left) missed.more = left;
    const best = scored.filter(e => e && Number.isFinite(e.cost)).sort((a, b) => a.cost - b.cost);
    // Not one it can reach: where it stands is closed off (a rooftop, a one-way dungeon), and says nothing about the banks (seen live:
    // each was remembered, and back outside there was "no bank known nearby" beside Lumbridge).
    // With banks left to search and any answer but "no way", those are kept, so that the next search goes on past them.
    if (!best[0]) {
        const shut = searched > 0 && (noWay === searched || World.underground(here) && locked > 1 && noWay + locked === searched && locks.length > 0);
        if (shut) delete missed.more;
        if (shut || !left) missed.length = 0;
        return null;
    }
    const { b } = best[0];
    return { x: b.x, y: b.y, z: b.z, name: b.name, kind: b.kind, k: b.k, ...(b.loc ? { loc: true } : {}) };
}

const WILD = Banks.WILD;
// `shop`: the shop itself, when it is that one it wants and not an item: two keepers may share a name (Varrock's Sarah has no farming shop).
const shopStands = (sdk, shop, here) => { try { return shop ? World.clusters(sdk, "shops", [shop.toLowerCase()], here) ?? [] : []; } catch { return []; } };
const keeperStands = (sdk, name, item, here, shop = null) => {
    const stands = shopStands(sdk, shop, here);
    return stands.length ? stands : World.stockists(sdk, item, here).get(name) ?? World.clusters(sdk, "names", [name], here) ?? [];
};
// Tiles from one place to another as the ground lies: a dungeon is drawn 6,400 tiles north of what is above it (World.surface).
const groundTiles = (a, b) => {
    const p = World.surface(a), q = World.surface(b);
    return Math.abs(p.x - q.x) + Math.abs(p.y - q.y) + World.FLOOR_TILES * Math.abs((p.z ?? 0) - (q.z ?? 0));
};
// However far: nothing is unreachable unless the route planner says so (the owner, 2026-12-23), and callers ask it (byRoute). A limit of 400
// tiles stood here: Shantay's waterskins, 504 from the Grand Exchange, were "unreachable", and the bots hunted locust riders for one.
const EXCHANGE_AT = { x: 3164, y: 3487, z: 0 };
const nearestKeepers = (sdk, names, at, places = {}, now = 0, what = "", wilderness = true, here = World.surface(at), access = {}) => names.flatMap(keeper => keeperStands(sdk, keeper.toLowerCase(), what, here, access.shop)
    .map(at => ({ keeper, at, k: Places.key("shop", at.x, at.y, what), d: groundTiles(at, here) })))
    // Not a shop where something attacked it lately (Danger.dangerNear): it would only be driven off again.
    .filter(k => (wilderness || !WILD(k.at)) && !Places.avoid(places, k.k, now) && !Danger.dangerNear(places, k.at, Places, now))
    .filter(k => !Places.avoid(places, Places.keeperKey(k.keeper, k.at), now)) // it was not there lately, whatever it went for
    .filter(k => {
        if (Places.shopAllowed(places, k.at, sdk) && !Places.unsafeApproach(places, here, k.at, now)) return true;
        access.denied = true;
        return false;
    }).sort((a, b) => Places.rank(places, a.k, now) - Places.rank(places, b.k, now) || a.d - b.d)
    // Two keepers of one shop (a shop keeper and an assistant a tile apart) are one shop: it is opened once (live: bud opened a Varrock shop twice).
    .filter((k, i, all) => !all.slice(0, i).some(o => Math.max(Math.abs(o.at.x - k.at.x), Math.abs(o.at.y - k.at.y)) <= 4 && (o.at.z ?? 0) === (k.at.z ?? 0))).slice(0, 4);

// The account as the client shows it (the account-type varbits) and the build it plays (the plan's parameter, else remembered, else
// the persona's). Restrictions first: the policy is what every activity follows.
/**
 * The combat style it trains and the kit for it (Styles), from what a client knows: its equipment, bag and bank, the game's shops
 * (read.shops), items (sdk.data.item) and spells (read.skillMethods, queries.canCast). `{ style, kit, prep }`: `prep` the step that
 * gets the kit ready, null when it is. Prices to choose by are the items' values (sdk.data.item); the shop's own price is read when it opens.
 */
function combatStyle({ sdk, world, inv, poss, lv, persona, policy, wielded, failed = () => false, questDone = null }) {
    const count = i => i?.amount ?? i?.count ?? 1;
    const worn = (sdk.getEquipment?.() ?? []).filter(i => i?.id > 0);
    const KIT = /bow$|bow \(|arrow|dart|knife|thrownaxe|javelin| rune$|staff/i;
    const owned = [...worn.map(i => ({ id: i.id, name: i.name, where: "worn", count: count(i) })), ...inv.map(i => ({ id: i.id, name: i.name, where: "carried", count: count(i) }))];
    for (const [n, c] of poss.banked ?? new Map()) if (c > 0 && KIT.test(n)) { const id = world.itemId(n); if (id) owned.push({ id, name: world.item(id)?.name ?? n, where: "bank", count: c }); }
    const shops = (world.allShops?.() ?? []).filter(s => !s.currency || /^coins?$/i.test(s.currency));
    const stocked = new Map();
    for (const s of shops) for (const i of s.stock ?? []) if (KIT.test(i.name ?? "")) { const e = stocked.get(i.id) ?? { id: i.id, name: i.name, keepers: [] }; e.keepers.push(...(s.keepers ?? []).map(k => k.name)); stocked.set(i.id, e); }
    const value = id => Math.max(1, world.shopValue?.(id) ?? world.item(id)?.value ?? 1);
    // The Exchange too, for runes and arrows no shop it knows stocks (a player buys its chaos runes there): priced at the guide.
    const exchange = policy.routes({ via: "ge" }) && policy.bank !== false;
    const guide = id => { try { const v = sdk.itemValue?.(id); return v?.guide > 1 ? v.guide : null; } catch { return null; } };
    if (exchange) for (const n of [...["Air", "Water", "Earth", "Fire", "Mind", "Body", "Chaos", "Death", "Nature", "Law", "Cosmic", "Blood", "Soul"].map(r => r + " rune"), ...["Bronze", "Iron", "Steel", "Mithril", "Adamant", "Rune"].map(m => m + " arrow")]) {
        const id = world.itemId(n); const g = id != null && !stocked.has(id) ? guide(id) : null; if (g) stocked.set(id, { id, name: world.item(id)?.name ?? n, keepers: [], ge: g }); }
    const priceOf = e => e.ge ?? value(e.id);
    // Not what it lately failed to buy (no keeper it could reach, or a price it could not pay): the next best kit instead.
    const sold = [...stocked.values()].filter(e => !failed(e.name)).map(e => ({ ...e, price: priceOf(e) }));
    // What it may spend on a kit: its coins above the emergency reserve (Supplies.reserve), as for any other purchase.
    const coins = Math.max(0, (poss.coins?.carried ?? 0) + (poss.coins?.banked ?? 0) - reserve({ persona }).coins);
    const buy = (name, amount) => { const e = [...stocked.values()].find(x => x.name.toLowerCase() === String(name).toLowerCase());
        return e?.keepers.length ? { do: "buy", item: e.name, amount, via: "shop", keepers: [...new Set(e.keepers)], price: value(e.id), forMethod: "combat", why: "buys " + (amount > 1 ? amount + " " : "a ") + e.name.toLowerCase() + " to train combat" }
            : e?.ge ? { do: "buy", item: e.name, amount, via: "ge", implemented: true, price: e.ge, forMethod: "combat", why: "buys " + (amount > 1 ? amount + " " : "a ") + e.name.toLowerCase() + " on the Exchange to train combat" } : null; };
    const has = n => owned.filter(o => o.name.toLowerCase() === n.toLowerCase());
    const ranged = Styles.rangedKit({ owned, sold, item: world.item, canWear: id => world.canWear(lv, id, questDone), coins });
    // To hand (worn or carried), apart from the bank: a banked rune casts nothing until it is taken out.
    const runesHeld = n => has(n).filter(o => o.where !== "bank").reduce((t, o) => t + o.count, 0);
    const runesBanked = n => has(n).filter(o => o.where === "bank").reduce((t, o) => t + o.count, 0);
    const self = (() => { try { return sdk.self(); } catch { return null; } })();
    const magic = Styles.magicKit({ wields: wielded, book: (() => { try { return sdk.spellbook?.(sdk.self()) ?? "normal"; } catch { return "normal"; } })(), spells: world.methods("magic") ?? [], level: lv.magic ?? 1, castable: name => { try { return sdk.canCast?.(self, name) === true; } catch { return false; } },
        runes: runesHeld, banked: runesBanked, sold: n => { const e = sold.find(x => x.name.toLowerCase() === n.toLowerCase()); return e ? e.price : null; }, coins, casts: 150 });
    const wieldedId = worn.find(i => i.name === wielded)?.id;
    const current = Styles.styleOf(world.item(wieldedId));
    const style = Styles.choose({ levels: lv, persona, rules: policy, current, can: s => (s === "ranged" ? Boolean(ranged) : s === "magic" ? Boolean(magic) : true) });
    const kit = style === "ranged" ? ranged : style === "magic" ? magic : null;
    const ammoName = kit?.ammo?.name;
    const prep = Styles.prepare({ style, kit, ammo: ammoName ? has(ammoName).filter(o => o.where !== "bank").reduce((t, o) => t + o.count, 0) : 0,
        ammoBanked: ammoName ? has(ammoName).filter(o => o.where === "bank").reduce((t, o) => t + o.count, 0) : 0,
        banked: n => has(n).filter(o => o.where === "bank").reduce((t, o) => t + o.count, 0), carried: n => has(n).filter(o => o.where === "carried").reduce((t, o) => t + o.count, 0), buy, coins, priceOf: n => sold.find(x => x.name.toLowerCase() === String(n).toLowerCase())?.price ?? null });
    return { style, kit, prep, current };
}

function accountOf(sdk, persona, params, life) {
    const varbit = id => { try { return typeof sdk.getVarbit === "function" ? sdk.getVarbit(id) : undefined; } catch { return undefined; } };
    const read = Account.readMode(varbit(Account.MODE_VARBIT), varbit(Account.HARDCORE_DEAD_VARBIT) ?? 0, life?.mode);
    const mode = read.mode;
    const build = Account.buildFor(persona, params.build && params.build !== "auto" ? params.build : life?.build);
    return { mode, build, modeConfirmed: read.confirmed, ...(read.why ? { modeWhy: read.why } : {}), policy: Settings.policy(Account.policy({ mode, build, persona })),
        change: Account.change(life?.mode, mode, read.confirmed) };
}

// Send one walk as Activity.walkChoice decided (`how`): the walk_to child, or the SDK's walk with the step's whole budget (its own default,
// 500 ticks, is too short for Lumbridge to a dungeon). `through(tile, tolerance, ms)`: a door that asked a question closed it and failed the
// walk; it answers and goes on, or null. Not after a timeout, which would spend the whole budget again. "ok" or "failed: why".
// `pays`: a quest's walk, or one that carries its fare (Life.withFare), which takes a charter ship and pays its fare where no other way goes (walkTo's charters).
async function sendWalk({ run, actions, through, note = () => {} }, { tile, tolerance, ms, how, pays = false }) {
    const byShip = said => pays && / is a charter ship to /.test(said ?? "");
    let ship = false;
    if (how.child) {
        const walked = await run("walk_to", { tile, tolerance, run: true }, ms);
        ship = walked.startsWith("failed") && byShip(walked);
        if (!ship) return walked.startsWith("failed") ? (await through(tile, tolerance, ms)) ?? walked : walked;
    }
    const go = more => actions.walkTo(tile.x, tile.y, tolerance, { z: how.to, run: true, teleports: how.teleports, timeoutTicks: how.ticks, stopOnQuestion: true, ...more });
    const t = Date.now();
    let w = await go(ship ? { charters: true } : {});
    if (!ship && w?.success === false && byShip(w.message)) w = await go({ charters: true });
    note("walkTo floor " + how.from + "->" + how.to + " " + (Date.now() - t) + " to " + tile.x + "," + tile.y + "," + how.to);
    if (w?.success !== false) return "ok";
    return (w.reason !== "timeout" ? await through(tile, tolerance, ms) : null) ?? Places.walkFailure(w.message);
}

/**
 * Take what lies at a spawn: walk there, then click until the bag holds `step.amount` (one) more of the item than before. Counted in units
 * of that item, not in bag slots: a stack that grew is a success, and an item it already had says nothing about the spawn. `result` gets
 * `walk`, `pickup` and `got`; `walk()` is the caller's walk, `blocked(tile)` whether a tile cannot be stood on.
 */
async function fetchSpawn({ sdk, actions, step, result, walk, blocked }) {
    const item = Activity.exactly(step.item);
    const units = () => sdk.getInventory().filter(i => item.test(i.name)).reduce((n, i) => n + (i.amount ?? i.count ?? 1), 0);
    const before = units(), missing = () => units() - before < (step.amount ?? 1);
    result.walk = await walk();
    for (let attempt = 0; result.walk === "ok" && attempt < (step.wait ? 8 : 3) && missing(); attempt++) {
        // A spawn is either an item lying on the ground or a map object with "Take" (the Lumbridge Swamp net is object 674): try both,
        // as a player would click whichever is there.
        const had = units();
        try {
            const ground = await actions.pickupItem(item, { timeoutTicks: 30 });
            if (!ground?.success) {
                const took = await actions.interactLoc(item, "Take", { timeoutTicks: 30 });
                result.pickup = took?.success ? "took object" : (ground?.message ?? "") + "; " + (took?.message ?? "");
            } else result.pickup = "picked up";
        } catch (error) { result.pickup = String(error?.message ?? error).slice(0, 100); }
        // Only a miss waits (for the spawn to come back): a pickup that worked moves straight on.
        if (units() <= had) await sdk.waitForTicks(3);
    }
    // An item on a table (a blocked tile) is taken from beside it, and not every side reaches it (seen live: the Lumbridge kitchen
    // knife, "I can't reach that!" from the west, taken from the east). Each free side in turn, as a player walks round the table.
    if (result.walk === "ok" && missing() && blocked(step.tile)) {
        const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => ({ x: step.tile.x + dx, y: step.tile.y + dy, z: step.tile.z ?? 0 })).filter(t => !blocked(t));
        for (const side of sides) {
            if (!missing()) break;
            const w = await actions.walkTo(side.x, side.y, 0, { z: side.z, run: true });
            if (w?.success === false) continue;
            try { const got = await actions.pickupItem(item, { timeoutTicks: 10 }); if (got?.success) result.pickup = "picked up from " + side.x + "," + side.y; } catch { /* the next side */ }
        }
    }
    result.got = !missing();
}

/**
 * What an open shop's shelf says of one item: `{ stock, why, remember }`. `stock` when it can be bought. `remember` is what to hold against the
 * shop: "for a while" when it is sold out, "never" when it is not on the list at all, null when it is there or the shop did not open (a shop
 * not seen says nothing about its stock; live: bud marked the Lumbridge store "no bucket" with three on the shelf).
 */
function shelfCheck({ opened, shop, item }) {
    const named = Activity.exactly(item), stock = shop?.items?.find(i => named.test(i.name)) ?? null;
    if (opened && stock && stock.count !== 0) return { stock, why: null, remember: null };
    return { stock: null, why: !shop ? "did not open" : stock ? "sold out" : "not stocked", remember: !shop ? null : stock ? "for a while" : "never" };
}

/**
 * A Quest Helper step with no NPC, object or item of its own to go to (Helper.stepFor): items used on each other, an item's own option,
 * the parts of an interface it highlights, or who and what its words name in view (Words). `result.target` says what it acted on or
 * lacked, `result.click` how the click went; nothing is clicked that the words do not name.
 */
const PUZZLE_CLICKS = 120, PUZZLE_SAME = 40; // a piece can be 34 presses of one button from its place (Tower of Life)
/** A tile as the map has it: in a private copy of a place, the tile it copies. */
const onMap = (sdk, t) => { if (!t) return null; try { return (t.x >= Questing.INSTANCE_X ? sdk.getTemplateTile?.(t.x, t.y, t.z ?? 0) : null) ?? t; } catch { return t; } };
async function playWords({ sdk, actions, step, result, through, talkOn, again = null, worked = null, grid = null, world = null, tries = 0, edible = () => false, dock = null, recover = async () => null, walk = async () => "failed", hunting = {} }) {
    const inv = sdk.getInventory() ?? [];
    const hunted = await Enchanted.hunt({ sdk, actions, text: step.why, state: hunting, walk: (at, near) => walk(at, near, 300000), level: sdk.getSkill?.("magic")?.level ?? 1,
        fight: o => Questing.castOut({ sdk, actions, text: step.why, bonuses: i => world?.item?.(i.id)?.bonuses, eat: async () => { if (!(sdk.getInventory() ?? []).some(edible)) return false; await actions.eatFood(Fighting.FOOD); return true; }, ...o }) });
    if (hunted) { result.target = "the Enchanted symbol: " + hunted.message; result.click = { success: hunted.success, message: hunted.message }; result.learnt = hunted.learnt ?? null; return; }
    const pulled = await Questing.talismansHunt({ sdk, text: step.why, walk });
    if (pulled) { result.led = pulled.said; result.target = "its talismans"; await talkOn(); return; }
    const crossed = await Questing.crossGrid({ sdk, actions, text: step.why, known: grid, edible });
    if (crossed) {
        result.target = "the grid: " + crossed.message;
        result.click = crossed;
        result.grid = crossed.known;
        // A square learnt is a step on, whether it held or gave way.
        result.learnt = crossed.known.gaps.length + crossed.known.firm.length > (grid?.gaps?.length ?? 0) + (grid?.firm?.length ?? 0) ? crossed.message : null;
        return;
    }
    const powered = await Questing.powerGolem({ sdk, actions, step });
    if (powered) {
        result.target = "the golem";
        result.click = powered;
        await talkOn();
        return;
    }
    const turned = await Questing.letterLock({ sdk, text: step.why });
    if (turned) {
        result.target = "the letter lock";
        result.click = turned;
        await talkOn();
        return;
    }
    const joined = await Questing.joinPipes({ sdk, text: step.why });
    if (joined) {
        result.target = "the junction box";
        result.click = joined;
        await talkOn();
        return;
    }
    const mirror = Words.reflects(step.why);
    if (mirror) {
        result.target = "the " + mirror;
        result.click = await Questing.reflect({ sdk, actions, name: mirror });
        await talkOn();
        return;
    }
    const round = Words.onEach(step.why, inv, sdk.getEquipment?.() ?? []);
    if (round) {
        result.target = round.items.map(i => i.name).join(", ") + " on every " + round.on;
        result.click = await Questing.useOnEach({ sdk, actions, plan: round, talkOn });
        return;
    }
    if (step.station) {
        result.target = step.station.items[0].name + " on a " + step.station.place;
        result.click = await Questing.useStation({ sdk, actions, step, through, talkOn, named: n => Words.mention(step.why, n) >= 0, rows: () => world.methods("crafting") });
        await talkOn();
        return;
    }
    if (step.do === "qh-combine") {
        const dug = await Questing.followKey({ sdk, step, walk: at => walk(at, 1, 300000), says: () => World.gameSays(sdk, 20) });
        if (dug) { result.target = "Enchanted key"; result.click = dug; await talkOn(); return; }
        const pulled = await Questing.followOrb({ sdk, step, edible, walk: at => walk(at, 1, 120000), says: () => World.gameSays(sdk, 20) });
        if (pulled) { result.target = "Locator orb"; result.click = pulled; await talkOn(); return; }
        const own = Questing.ownVerb(step, inv);
        if (own) {
            result.target = own.option + " " + own.item.name;
            sdk.useItem(own.item.slot, own.option);
            await sdk.waitForTicks(2); await talkOn();
            return;
        }
        const off = await Questing.offToCombine({ sdk, actions, items: step.items, inv });
        if (off) { result.takenOff = off; await sdk.waitForTicks(1); }
        const pairs = Words.pairs(step.items, off ? sdk.getInventory() ?? [] : inv);
        if (!pairs.length) { result.target = step.items.filter(g => !inv.some(i => g.ids?.includes(i.id) || i.name === g.name)).map(g => g.name).join(" and ") + " not in the bag"; return; }
        const bag = () => (sdk.getInventory() ?? []).map(i => i.id + "x" + (i.count ?? i.amount ?? 1)).sort().join();
        const start = bag();
        const lightAt = await Questing.toFireGround({ sdk, actions, text: step.why, tries, clear: t => sdk.fireTileClear?.(sdk.self(), t) !== false, blocked: t => sdk.tileBlocked?.(sdk.self(), t) === true });
        if (lightAt) result.lightAt = lightAt;
        await Questing.lookTo({ sdk, text: step.why });
        for (const [a, b] of pairs.slice(0, 6)) {
            result.target = a.name + " on " + b.name;
            result.click = await actions.useItemOnItem(a, b, { timeoutTicks: 6 });
            // A make menu it opens: the product the words name, else the first.
            const menu = sdk.getCreationMenu?.();
            if (menu?.items?.length) {
                const product = menu.items.find(i => Words.mention(step.why, i.name) >= 0) ?? menu.items[0];
                result.made = product.name; result.click = await actions.makeFromMenu(product.name, 28);
            }
            await talkOn();
            // The bag changed: the helper is asked again before anything else is joined.
            if (bag() !== start) break;
        }
        return;
    }
    if (step.do === "qh-item") {
        const click = Words.itemClick(step.verb === "dig" ? { ...step, ids: inv.filter(i => /^spade$/i.test(i.name)).map(i => i.id).concat(-1) } : step, inv);
        if (!click) { result.target = "no " + (step.item ?? "item the words name") + " in the bag to " + step.verb; return; }
        result.target = click.label + " " + click.name;
        // What is dug up needs a slot (Creature of Fenkenstrain's legs, seen live: a full bag, dug 28 times).
        if (step.verb === "dig") { const ate = await Questing.biteForRoom({ sdk, item: step, edible, keep: step.keep ?? [] }); if (ate) result.ate = ate; }
        // By the option's words, as a client sends them: a quest listens for "Read" or "Dig", not a number (seen live: Elemental
        // Workshop's book, The Golem's letter, X Marks the Spot's spade).
        sdk.useItem(click.slot, click.label);
        await sdk.waitForTicks(2); await talkOn();
        if (await Questing.sayNumber({ sdk, text: step.why }) != null) await talkOn();
        for (let n = 1; n < (step.times ?? 1); n++) { const next = sdk.getInventory().find(i => i.name === click.name); if (!next) break; sdk.useItem(next.slot, click.label); await sdk.waitForTicks(2); }
        if (step.then || step.picks) {
            const grown = () => (sdk.getNearbyLocs?.({ radius: 3 }) ?? []).find(l => (step.then ? Helper.showsAs(l, step.then) && (l.options ?? []).some(Boolean) : (l.options ?? []).some(o => /^pick\b/i.test(o ?? ""))));
            for (let t = 0; t < 8 && !grown(); t++) await sdk.waitForTicks(1);
            const plant = grown();
            if (!plant) { result.click = { success: false, message: "nothing grew by the " + step.item }; return; }
            const act = () => actions.interactLoc(plant, plant.options.find(Boolean), { timeoutTicks: 20 });
            result.click = await through(await act(), act, plant); await talkOn();
            return;
        }
        const drawn = await Questing.joinDrawings({ sdk });
        if (drawn) { result.click = drawn; result.target = drawn.message; await actions.closeInterface?.(); await sdk.waitForTicks(1); return; }
        const due = Words.waitsFor(step.why);
        if (due) result.came = await Questing.waitCome({ sdk, name: due }) ? due : "no " + due + " came";
        return;
    }
    if (step.do === "qh-emote") {
        const emote = (typeof sdk.emotes === "function" ? sdk.emotes() ?? [] : []).find(e => e.sprite === step.spriteId);
        if (!emote) { result.click = { success: false, message: "no emote with picture " + step.spriteId + " in the emote tab" }; return; }
        result.target = emote.name;
        const stand = Questing.emotePlace({ step, npcs: sdk.getNearbyNpcs?.({ radius: 15 }) ?? [], here: sdk.location?.(sdk.self?.()) ?? null, clusters: (kind, keys, at) => { try { return sdk.npcClusters(kind, keys, at); } catch { return []; } } });
        if (stand) result.stood = String((await actions.walkTo(stand.x, stand.y, 1, { z: stand.z, run: true, timeoutTicks: 60 }))?.message ?? "").slice(0, 60);
        const play = async () => { sdk.emote(emote.index); await sdk.waitForTicks(4); await talkOn(); };
        const who = step.ids?.length ? Helper.npcFor(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], { ids: step.ids, at: step.at, option: "Talk-to", why: step.why }) : null;
        const talk = who && /\btalk\b/i.test(step.why ?? "") ? Helper.npcOption("Talk-to", who.options, "") : null;
        const ask = async () => { const act = () => actions.interactNpc(who, talk, { timeoutTicks: 30 }); result.click = await through(await act(), act, who); await talkOn(); };
        // In the words' order: "Talk to Checkal and flex", "Perform the Goblin Bow next to Mistag and talk to him".
        if (talk && /^talk\b/i.test(step.why)) await ask();
        await play();
        if (talk && !/^talk\b/i.test(step.why)) await ask();
        return;
    }
    if (step.do === "qh-sail") {
        const aboard = () => { try { return sdk.aboard?.(sdk.self()) === true; } catch { return false; } };
        if (!aboard()) {
            const plankHere = () => (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).filter(l => (l.options ?? []).some(o => /^board/i.test(o ?? ""))).sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))[0];
            let plank = plankHere(), way = "ok";
            for (const at of [dock ?? []].flat()) { if (plank) break; way = await walk(at, 3, 300000); plank = plankHere(); }
            const board = async () => {
                const act = () => actions.interactLoc(plank, plank.options.find(o => /^board/i.test(o ?? "")), { timeoutTicks: 30 });
                result.click = await through(await act(), act, plank);
                for (let t = 0; t < 10 && !aboard(); t++) await sdk.waitForTicks(1);
            };
            if (plank) {
                const since = Math.max(0, ...(sdk.getChat?.({ limit: 1 }) ?? []).map(m => m.serial ?? 0));
                await board();
                const wright = aboard() ? null : await recover(World.gameSays(sdk, 20).filter(m => (m.serial ?? 0) > since)); // lost at sea, or left at another port
                if (wright) { result.recovered = wright; await board(); }
            }
            if (!aboard()) { result.click = { success: false, message: "not aboard a boat" + (plank ? ": the " + plank.name + " did not take it on" : ", and no gangplank in view" + (way === "ok" ? "" : ", nor a way to its dock: " + String(way).replace(/^failed: /, ""))) }; return; }
        }
        // At the helm already it offers Stop-navigating in place of Navigate: steered on.
        const steering = (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).some(l => l.name === "Helm" && (l.options ?? []).includes("Stop-navigating"));
        if (steering) result.click = { success: true };
        for (let n = 0; n < 2 && !steering; n++) { result.click = await actions.interactLoc(/^Helm$/, "Navigate", { timeoutTicks: 20 }); if (result.click?.success) break; await sdk.waitForTicks(2); }
        if (!result.click?.success) return;
        await sdk.waitForTicks(2);
        // As near as the place asks (Quest Helper lights up 5 tiles round it); a quay the hull cannot come that close to, from further off.
        for (const tolerance of [4, 8]) { result.click = await actions.sailTo(step.at.x, step.at.y, tolerance, { timeoutTicks: 2000 }); if (result.click?.success || result.click?.reason !== "cant_reach") break; }
        result.target = "sails to " + step.at.x + "," + step.at.y;
        // What comes next (a gangplank, something to let go or salvage) is done off the helm.
        if (result.click?.success) await actions.interactLoc(/^Helm$/, "Stop-navigating", { timeoutTicks: 10 });
        // Into a cave: taken inside as it comes to the mouth, boat and all, and no way over the sea is left from there.
        const inside = /^sail into\b/i.test(step.why ?? "") && aboard();
        if ((result.click?.success && step.ashore) || inside) {
            // A port's plank or mooring answers from the deck, some way off.
            const offHere = () => (sdk.getNearbyLocs?.({ radius: 32 }) ?? []).filter(l => (l.options ?? []).includes("Disembark")).sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))[0];
            let off = offHere();
            for (let t = 0; t < 10 && !off; t++) { await sdk.waitForTicks(1); off = offHere(); }
            result.click = off ? await actions.interactLoc(off, "Disembark", { timeoutTicks: 20 }) : { success: false, message: "nothing to go ashore by in view" };
            for (let t = 0; t < 10 && result.click?.success && aboard(); t++) await sdk.waitForTicks(1);
        }
        await talkOn();
        return;
    }
    const wept = await Questing.collectTears({ sdk, actions, step });
    if (wept) { result.click = wept; result.target = wept.message; await talkOn(); return; }
    const lockUp = await Questing.oldLock({ sdk, text: step.why });
    if (lockUp) { result.click = lockUp; result.target = lockUp.message; await talkOn(); return; }
    if (step.do === "qh-widget") {
        // A puzzle lights up its next button after each click: followed to its end, as a player does, while what it lights changes now and then.
        const same = (a, b) => a.length === b.length && a.every((c, i) => c.id === b[i].id && c.child === b[i].child);
        const code = await Questing.enterCode({ sdk, step });
        if (code) { result.typed = "code " + code; result.target = "the keypad"; await talkOn(); return; }
        const book = await Questing.openBook({ sdk, text: step.why, clicks: step.clicks });
        if (book) result.read = book;
        const called = await Questing.callUp({ sdk, text: step.why, clicks: step.clicks, talkOn });
        if (called) { result.click = called; result.target = called.message; return; }
        let clicks = step.clicks, still = 0, n = 0, placed = 0;
        while (clicks.length && n < PUZZLE_CLICKS && still < PUZZLE_SAME) {
            for (const c of clicks) {
                if (c.child >= 0 || c.itemId >= 0) sdk.clickComponentWithOption(c.id, 1, c.child, c.itemId); else sdk.clickComponent(still ? Questing.buttonOf(sdk, c.id) : c.id, 1); // nothing changed: the button it lies in
                await sdk.waitForTicks(again ? 1 : 2);
            }
            // Its tab is open and the guide cannot see it: the first of its list that can be chosen.
            const list = still ? Questing.listBeside(sdk, step.why, clicks[0].id) : null;
            if (list != null) { sdk.clickComponentWithOption(list, 1, Questing.rowSlot(sdk, list, still - 1), -1); await sdk.waitForTicks(1); }
            n += clicks.length;
            let next = again ? await again() : null;
            // The piece in hand is in its place: the next one, until none lights a button.
            if (next?.helper?.kind === "PuzzleStep" && next.do === "qh-words") { placed++; next = (await Questing.pickPiece({ sdk, text: next.why, again }))?.next; if (next) clicks = []; }
            if (next?.do !== "qh-widget") break;
            still = same(next.clicks, clicks) ? still + 1 : 0; clicks = next.clicks;
            // Its Close button is the client's own to answer: closed as Escape closes it (Castle Drakan's clock).
            if (still === 1 && /^close the \w+\.?$/i.test(step.why ?? "") && sdk.isInterfaceOpen?.(clicks[0].id >> 16)) { await actions.closeInterface?.(); await sdk.waitForTicks(1); break; }
            // Its window is shut: opened from what the quest last worked on, then clicked again (The Eyes of Glouphrie's machine, 34 tries).
            if (still === 1 && !result.opened && Questing.windowShut(sdk, clicks)) {
                const shut = await Questing.openPuzzle({ sdk, actions, worked, text: step.why, through });
                if (shut) { result.opened = shut.target; if (shut.click?.success !== false) { still = 0; const lit = await again(); if (lit?.do !== "qh-widget") break; clicks = lit.clicks; } }
            }
        }
        result.clicks = n;
        const typed = await Questing.typeWords({ sdk, step });
        if (typed) result.typed = typed;
        if (placed || (n >= PUZZLE_CLICKS && still < PUZZLE_SAME)) result.puzzling = placed; // part of it done, or more of it to do
        result.target = "clicked " + step.clicks.map(c => (c.id >> 16) + ":" + (c.id & 65535)).join(", ");
        await talkOn();
        return;
    }
    const toCheck = Words.checked(step.why, inv);
    if (toCheck.length) {
        result.target = "Check " + toCheck.map(i => i.name).join(", ");
        for (const i of toCheck) { sdk.useItem(i.slot, i.options.find(o => /^check$/i.test(o ?? ""))); await sdk.waitForTicks(2); await talkOn(); }
        return;
    }
    const lock = await Questing.turnLock({ sdk, text: step.why });
    if (lock) { result.click = lock; result.target = lock.message; await talkOn(); return; }
    const led = await Questing.followArrow({ sdk, actions, text: step.why, talkOn });
    if (led) { result.click = led; result.target = led.message; return; }
    // A puzzle with nothing lit: it is shut, or no piece of it is in hand.
    if (step.helper?.kind === "PuzzleStep" && again) {
        const pick = () => Questing.pickPiece({ sdk, text: step.why, again });
        let next = await pick();
        if (!next) {
            const shut = await Questing.openPuzzle({ sdk, actions, worked, text: step.why, through });
            if (shut) {
                Object.assign(result, shut);
                if (shut.click?.success === false) return;
                const lit = await again();
                next = lit && lit.do !== "qh-words" ? { next: lit } : await pick();
            }
        }
        if (next?.next?.do === "qh-widget") return playWords({ sdk, actions, step: next.next, result, through, talkOn, again, world, tries, edible });
        if (next?.click) { result.click = next.click; result.target = next.click.message; return; }
        if (next || result.click) return;
    }
    const enchanted = await Questing.castCarried({ sdk, text: step.why });
    if (enchanted) { result.click = enchanted; result.target = enchanted.message; return; }
    const hit = Words.inView(step.why, { npcs: sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], locs: sdk.getNearbyLocs?.({ radius: 20 }) ?? [], ground: sdk.getGroundItems?.({ radius: 15 }) ?? [] });
    const sought = hit ? null : await Questing.toSomebody({ sdk, actions, text: step.why, npcsNamed: names => world.npcsNamed(names, onMap(sdk, sdk.location(sdk.self()))), tries });
    if (sought) { result.click = sought; result.target = sought.message; return; }
    if (!hit) { result.target = "nothing the words name is in view"; return; }
    result.target = hit.target.name + "@" + hit.target.x + "," + hit.target.y;
    const act = () => hit.on === "ground" ? actions.pickupItem(hit.target, { timeoutTicks: 20 }) : hit.on === "npc" ? actions.interactNpc(hit.target, hit.option, { timeoutTicks: 30 }) : actions.interactLoc(hit.target, hit.option, { timeoutTicks: 30 });
    if (hit.on === "ground") result.click = await Questing.clickAndTalk({ sdk, act, through, target: hit.target, talkOn, gets: [hit.target.id] });
    else { result.click = await through(await act(), act, hit.target); await talkOn(); }
}

// One step of the character's own life, by what a player would do: walk, pick up, fish. Every action is checked afterwards.
async function live(ctx, observation, persona, life, account, session = {}) {
    const { sdk, params } = ctx;
    const world = worldOf(ctx);
    // The Wilderness as TSPS draws it (a static rule over the map), under the ground too.
    Banks.useWild(typeof sdk.wildernessTile === "function" ? t => sdk.wildernessTile(t) : null);
    const danger = { flee: null, fought: [] };
    const actions = reachOrWalk(ctx.actions, sdk, () => danger.flee ? "leaving: " + (danger.flee.name ?? "attacked") : null, clickJitter(persona));
    // Route plans to await: spread over game ticks when the SDK can (actions.planRoute), remembered per player (Sdk.adapt).
    const plan = ctx.plan;
    const t0 = Date.now();
    const chatFrom = lastSerial(sdk);
    const learned = life?.learned ?? {};
    const skilling = need("skilling"), economy = need("economy"), knowledge = need("knowledge");
    const level = observation.skills.find(s => s.name === "fishing")?.baseLevel ?? 1;
    const lastBank = life?.bank ?? null;
    // Members content counts when the world is a members world (a client rule, sdk.queries.membersWorld) and the plan's `members`
    // toggle is on (default): a free-to-play character on a members world plays free content only (owner, 2026-12-20).
    const onMembers = playsMembers(sdk, params);
    const sections = skilling ? skilling.train.methodsFor("fishing", level, { members: onMembers }) : [];
    // A Group Ironman's group storage, as the client was sent it (it is sent only while the storage is open, so a non-empty list is a sighting).
    const shared = typeof sdk.getWidgetItems === "function" ? sdk.getWidgetItems(Account.GROUP_STORAGE_INV) ?? [] : [];
    const poss = possessions({ ...observation, lastBank, reserveCoins: reserve({ persona }).coins, sharedOpen: shared.length > 0, shared, lastShared: life?.shared ?? null });
    const here = sdk.location(sdk.self());
    // What it learned about places, with old empty-spawn lists carried over; the clock is the player's own (a player knows the time).
    const now = Date.now();
    let places = Places.migrate(life, now);
    const inv = sdk.getInventory();
    const rawBefore = inv.filter(item => /^raw /i.test(item.name)).length;
    // Raw meat a started quest still needs (Druidic Ritual's beef, rat, bear and chicken) is the quest's, not a catch: banking it "to cook
    // later" was refused by the inventory guard and left an idle step, 38 times over (seen live: Stress 4, Raw beef and Raw rat meat).
    const questRaw = Inventory.questItems(Questing.QUESTS, (k, q) => Boolean(life?.questsStarted?.[q.key]) && !(() => { try { return Boolean(sdk.questComplete(sdk.self(), q.name)); } catch { return false; } })());
    const raw = [...new Set(inv.filter(item => /^raw /i.test(item.name) && !questRaw.has(item.name.toLowerCase())).map(item => item.name))];
    const cooked = [...new Set(inv.filter(item => Cooking.isCooked(item.name)).map(item => item.name))];
    const cookLevel = observation.skills.find(s => s.name === "cooking")?.baseLevel ?? 1;
    const { mode, build, policy } = account;
    // Under attack: an account that never fights leaves at once; anyone leaves when its health falls below 60%.
    const me = sdk.getPlayer?.() ?? {};
    const maxHp = observation.skills.find(s => s.name === "hitpoints")?.baseLevel ?? 10;
    // Attacked: a monster (an NPC with Attack) facing it (Danger.threats), not getPlayer().inCombat, which a banker or guard facing it
    // also sets (seen live: a bot at 5/15 by Falador's bankers "fled" 20+ cycles in a row, each one "got away").
    const attackers = Danger.threats({ npcs: sdk.getNearbyNpcs?.({ radius: 10 }) ?? [], me }).sort((a, b) => (b.combatLevel ?? 1) - (a.combatLevel ?? 1));
    const attacked = attackers.length > 0;
    const lowHealth = attacked && (me.hitpoints ?? maxHp) < 0.6 * maxHp;
    // A price it saw in a shop itself beats the economy package's estimate (Journal: remembered, with when it was seen).
    // The Grand Exchange guide price, as a player looks it up (sdk.read.itemValue: the GE, a price check, the Wiki). The economy's
    // stored quotes cover 183 tools and gear: without this a fighter valued cowhide, bones and raw beef at nothing, left them, and its
    // selling trips never counted them as stock (seen live: Mid 8 killed 40 cows and left every hide "not interested").
    // A guide of 1 is the game's mark for an item with no market (an enchanted meat, a coin pouch: "You can't trade that item on the
    // Grand Exchange", seen live, Mid 4 offering its Druidic Ritual meats): no price, so never stock for a trip.
    // One that cannot be traded has a guide price all the same (a Dramen staff, a Runecraft cape, seen live): not for sale to anybody.
    const guidePrice = id => { try { return id == null ? null : marketPrice(world.item(id), sdk.itemValue?.(id)); } catch { return null; } };
    // To buy at: what the Exchange's offer screen showed for it lately, when that is more (Exchange.askOf).
    const buyGuide = id => { const guide = guidePrice(id); return id == null ? guide : Exchange.askOf(life?.asks, world.item(id)?.name, guide, now); };
    const bought = economy?.acquire?.guided?.(economy.acquire, guidePrice) ?? economy?.acquire;
    const acquire = bought && { ...bought, tooFar: keepers => Life.pastExchange(nearestKeepers(sdk, keepers, here, places, now, "", policy.wilderness)[0]?.d, groundTiles(EXCHANGE_AT, World.surface(here))) };
    // The least a shop purchase may cost it (Supplies.leastCost): under that it earns first instead of setting off.
    const buyLeast = s => { const id = world.itemId(s.item); return leastCost(s, { guide: buyGuide(id), value: world.shopValue(id), shown: life?.unaffordable?.[String(s.item).toLowerCase()]?.price, persona }); };
    const rememberedPrice = id => {
        const name = Object.keys(Life.ITEM_ID).find(n => Life.ITEM_ID[n] === id);
        const seen = name ? Journal.priceOf(life, name, now) : null;
        return seen?.buy != null ? { buy: seen.buy, from: "seen " + seen.confidence } : economy?.priceOf?.(id) ?? null;
    };
    // Which activity. A plan that names one is obeyed (an explicit test assignment, still within the account's rules). Otherwise the
    // character chooses from the whole game (Choices: the knowledge catalogue, account rules first, one goal per family, its own
    // priorities, ambitions and circumstances, and the goal it committed to for its session). Without the catalogue: the older chooser.
    const questDone = name => { try { return Boolean(sdk.questComplete(sdk.self(), name)); } catch { return false; } };
    const knownMonsters = Object.values(life?.monsters ?? {}).map(m => Fighting.opinion(m)).filter(Boolean);
    const auto = !params.activity || params.activity === "auto";
    const abandonedNow = a => {
        const entry = Journal.recentlyAbandoned(life, a, now);
        return Boolean(session.bored?.has(a)) || Activity.holdUntil(life?.holds?.[a]) > now
            || Boolean(entry && (!Activity.toolStop(entry.text) || now - entry.at < 5 * 60000));
    };
    // How long it keeps to what it chose: the same clock a step runs to (Agenda: until bored of it, a grinder for its session).
    const commitMinutes = Agenda.commitment({ agenda: session.agenda ?? {}, left: session.left ?? Infinity });
    const lvAll = Object.fromEntries(observation.skills.map(s => [String(s.name).toLowerCase(), s.baseLevel]));
    const priority = auto && params.priority && params.priority !== "auto" ? params.priority : null;
    const skip = new Set(session.skip ?? []);
    if (priority && abandonedNow(priority)) skip.add(priority);
    // What it gave up on and is not to retry yet (a hold with a retry time, longer each time it fails again): not a choice for now.
    for (const [a, h] of Object.entries(life?.holds ?? {})) if (Activity.holdUntil(h) > now) skip.add(a);
    const catalogue = auto ? (knowledge?.catalogue?.() ?? null)?.map(e => withQuestCombat(e, life?.questCombat)) ?? null : null;
    const lookupQC = k => withQuestCombat(knowledge?.lookup?.(k), life?.questCombat);
    let chose, kept = null, planned = null;
    // What can be played: the fixed adapters, and every quest the client's Quest Helper supports (Choices.helperAdapter).
    const registry = [Choices.helperAdapter(sdk.getQuestHelper?.()?.catalog?.quests ?? [], Helper.keyFor, { members: onMembers, held: Settings.questHeld(k => Questing.questHeld(life?.questLog, k, Date.now(), Helper.PLAYS)) }), ...adaptersFor(world)];
    // Asked to quest with a quest as its wish: that quest (seen live: Spook, asked for The Restless Ghost, fetched an egg for
    // Cook's Assistant, the first unfinished walkthrough).
    const wishedQuest = params.activity === "questing" ? Object.entries(Questing.QUESTS).find(([, q]) => q.key === params.wish)?.[0] ?? null : null;
    // A quest it has no walkthrough of its own for is played from Quest Helper's steps (Helper), when the SDK can ask it.
    const helperWish = params.activity === "questing" && params.wish && !wishedQuest ? String(params.wish) : null;
    // Asked to quest with none named, and its own walkthroughs all done: the next quest Quest Helper can play (seen live: 28 quest
    // bots idled on "no quest left that it plays" with the bridge's whole list open to them).
    // Its list loads only once a quest is asked: after a login it is empty, so it opens the panel on the quest it was playing first.
    if (params.activity === "questing" && !params.wish && !(sdk.getQuestHelper?.()?.catalog?.quests?.length) && typeof actions?.questHelper === "function") {
        const open = Choices.helperOpen(life?.questLog, life?.questsStarted);
        if (open) await actions.questHelper(String(open).replace(/^quests\//, "").replace(/-/g, "_"), { timeoutTicks: 60 }).catch(() => null);
    }
    const helperAfter = params.activity === "questing" && !params.wish && Object.values(Questing.QUESTS).every(q => questDone(q.name))
        ? Choices.helperNext(sdk.getQuestHelper?.()?.catalog?.quests ?? [], { members: onMembers, held: Settings.questHeld(k => Questing.questHeld(life?.questLog, k, Date.now(), Helper.PLAYS)), seed: persona?.seed ?? persona?.name ?? null }) : null;
    const helperQuest = helperWish ?? helperAfter;
    if (!auto) chose = { activity: params.activity, why: ["asked to"], ...(wishedQuest ? { quest: wishedQuest } : {}), ...(helperQuest ? { helperQuest } : {}) };
    else if (catalogue) {
        const names = new Map(catalogue.filter(e => e.family === "quests").map(e => [e.key, e.name])), seenDone = new Map(); // one quest-tab read per quest per step
        const doneKey = k => names.has(k) ? (seenDone.has(k) ? seenDone.get(k) : seenDone.set(k, questDone(names.get(k))).get(k)) : null;
        const seed = persona.seed ?? Persona.seedFor(observation.name);
        const whole = { ...persona, seed, ambitions: persona.ambitions ?? Persona.ambitionsFor(seed) };
        // Its lifetime ambitions, worked back to one step it can take (Progression), saved in its note across sessions. A preference
        // for the chooser, not an order: account rules, safety and a manual priority come first.
        try {
            planned = Progression.plan({ catalogue, lookup: lookupQC, requirementsOf: reqWith(withGates(knowledge.requirementsOf, world, catalogue), learned), guide: knowledge.guideOrder?.() ?? [], persona: whole,
                rules: policy, registry, levels: lvAll, combatLevel: Fighting.combatLevel(lvAll), done: doneKey, saved: life?.progress ?? null,
                minutesLeft: session.left ?? Infinity, now, abandoned: abandonedNow, seed, wish: params.wish || null,
                diaries: Objectives.DIARY_TASKS.map(r => ({ key: r.key, needs: Objectives.diaryNeeds(r, world), done: Boolean(life?.diaryDone?.[r.key]) || Objectives.diaryAside(life?.diaryStuck, r.key, Date.now()) })) });
            if (planned.step && skip.has(planned.step.activity)) planned = { ...planned, step: null };
        } catch (error) { planned = { error: String(error?.message ?? error).slice(0, 100), step: null, parents: [], retired: [] }; }
        const plannedLabel = planned.step ? Progression.label(planned.step, knowledge.lookup) : null;
        const pick = Choices.reconsider(catalogue, { priority, skip, persona: whole, seed, rules: policy, goal: planned.step ? { entry: planned.step.entry, why: "towards " + plannedLabel, bonus: Math.max(1, Math.min(Choices.GOAL_BONUS, 1 + planned.step.score)) } : null,
            levels: lvAll, combatLevel: Fighting.combatLevel(lvAll), registry, learned, coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0),
            done: doneKey,
            stats: life?.stats ?? {}, last: life?.goal?.session ?? null, monstersHard: knownMonsters.length > 0 && knownMonsters.every(o => o.tooHard), abandoned: abandonedNow,
            // Its circumstances: a quest it started (kept across restarts), what it holds, quests finished lately, time left today.
            started: k => Boolean(life?.questsStarted?.[k]), has: n => (poss.holds?.(n)?.total ?? 0) > 0,
            recentQuests: (life?.census?.questTimes ?? []).filter(t => now - t < 2 * 3600000).length, minutesLeft: session.left ?? Infinity,
            committed: life?.chosen?.key ? life.chosen : null, now }, { holds: life?.holds ?? {}, until: Activity.holdUntil });
        // Nothing even after every hold was reconsidered: say what is held and what the account's rules leave out.
        if (!pick.activity && (priority || skip.has("fishing") || abandonedNow("fishing"))) return { acted: false, step: { do: "idle", why: "no permitted alternative available (held: " + ([...skip].join(", ") || "none") + "; blocked " + (pick.left?.blocked ?? 0) + ", forbidden " + (pick.left?.forbidden ?? 0) + ")" }, priority };
        chose = pick.activity ? { activity: pick.activity, key: pick.key, quest: pick.offer?.quest ?? null, helperQuest: pick.offer?.helperQuest ?? null, why: pick.why, goal: pick.goal, alternatives: pick.alternatives.map(a => a.key), ambition: pick.ambition?.key ?? null, left: pick.left }
            : { activity: "fishing", why: pick.why };
        if (pick.key && life?.chosen?.key === pick.key) kept = life.chosen;
    } else {
        const quests = Questing.wantsToQuest({ persona, rules: policy, done: questDone }) && !abandonedNow("questing");
        chose = quests ? { activity: "questing", why: ["wants to finish a quest"] } : Gathering.motives({ activities: Registry.activities(Registry.forWorld(world)), persona, policy, abandoned: abandonedNow, levels: lvAll, stats: life?.stats ?? {},
            monstersHard: knownMonsters.length > 0 && knownMonsters.every(o => o.tooHard), last: life?.goal?.session ?? null });
        kept = life?.chosen && !quests && (commitMinutes == null || now - life.chosen.at < commitMinutes * 60000) && !abandonedNow(life.chosen.activity) ? life.chosen : null;
        if (kept && kept.activity !== chose.activity) Object.assign(chose, { activity: kept.activity, why: ["keeps to what it chose " + Math.round((now - kept.at) / 60000) + " min ago"] });
    }
    // An exact method (a Registry key, from an objective, the note or the `method` parameter) is checked against the account before
    // anything is spent: level, build, membership, combat level. It then rides through preparation, travel, execution and verification
    // as `step.key`; a method the catalogue no longer lists is dropped and the choice stands.
    const wanted = params.method || life?.chosen?.method || null;
    if (wanted) {
        const reg = Registry.forWorld(world), found = reg.methods.find(m => m.key === wanted);
        const ok = Registry.eligible(reg, wanted, { levels: lvAll, rules: policy, account: { members: observation.members ?? onMembers, combatLevel: Fighting.combatLevel(lvAll) } });
        if (ok.ok) { chose.method = found.method.name; chose.methodKey = wanted; if ((found.asked ?? found.activity) !== chose.activity) { chose.activity = found.asked ?? found.activity; chose.why = ["asked for method " + wanted, ...(chose.why ?? [])]; } }
        else if (params.method) chose.methodBlocked = wanted + ": " + ok.why;
        // A quest the game refused it until done (learned): the exact method waits for it, whatever the registry says.
        const gate = found ? Refusal.questsFor(learned, "skills/" + found.skill).map(k => knowledge?.lookup?.(k)?.name ?? k).filter(n => !questDone(n)) : [];
        if (ok.ok && gate.length) { delete chose.method; delete chose.methodKey; if (params.method) chose.methodBlocked = wanted + ": needs " + gate.join(", ") + " first (refused before)"; }
    }
    // A pinned diary task whose level it lacks: it trains that skill first (no levels are given), then plays the task.
    // Or the one its achievement-diaries ambition has ready (Progression: every level it needs is met, not done yet).
    // A task the tab already counted is done: not played again, pinned or not (seen live: a bot chopped on after the count rose).
    // The plan's own ask (a pinned `method`, a named activity) comes before the diary task its ambition has ready: an explicit test is that
    // test (seen live: a probe pinned to cooking shrimps walked to Varrock to browse Thessalia's shop for a diary).
    const asked = Boolean(params.method) || (params.activity && params.activity !== "auto");
    const diaryPinned = Objectives.DIARY_TASKS.find(r => r.key === (params.diary || (asked ? null : planned?.diaryReady)) && !life?.diaryDone?.[r.key] && (r.key === params.diary || !Objectives.diaryAside(life?.diaryStuck, r.key, Date.now()))) ?? null;
    const diaryShort = diaryPinned ? Objectives.diaryGap(diaryPinned, { world, levels: lvAll }) : null;
    if (diaryShort) Object.assign(chose, { activity: diaryShort.skill, diaryGap: diaryShort, why: ["trains " + diaryShort.skill + " to " + diaryShort.level + " for " + diaryPinned.key, ...(chose.why ?? [])] });
    const activity = chose.activity;
    const products = [...new Set(inv.filter(item => Gathering.isProduct(world, item.name)).map(item => item.name))];
    const skillLevel = name => World.levelOf(observation.skills, name);
    // A fighter: the monster its level and nerve allow, where the map shows it (npcClusters by name), its weapon, its loot.
    const lv = Object.fromEntries(observation.skills.map(s => [String(s.name).toLowerCase(), s.baseLevel]));
    const wielded = (() => { try { return sdk.getEquipmentItem?.(3)?.name ?? null; } catch { return null; } })();
    // The nearest cluster of a monster, skipping one where it just failed (a fenced field: "I can't reach that!" at every cow, live
    // 2026-12-18, a bot at Lumbridge's east field), so the next fight goes to another field. Places keys a fight by its cluster.
    // `farArea`: the same however far off, for when none is near (only the route planner says a place cannot be reached).
    // A boss kept in a pen is met at its gate (Fighting.penned).
    const bosses = Fighting.penned({ world, done: questDone }), gateOf = name => bosses.find(p => p.name.toLowerCase() === name.toLowerCase())?.at ?? null;
    const monsterArea = (name, reach, several = false) => gateOf(name) ? (Places.avoid(places, Places.key("fight", gateOf(name).x, gateOf(name).y, name.toLowerCase()), now) ? null : gateOf(name)) : Fighting.areaOf(World.clusters(sdk, "names", [name.toLowerCase()], here) ?? [], { name, here, places, now, allowed: a => (policy.wilderness && !several) || !WILD(a), reach, several });
    const farArea = name => monsterArea(name, Infinity);
    // The fight picker's candidates (TSPS's spawned monsters, by catalogue level), the one its chooser picked, and what each drops.
    const fightFrom = fightCandidates(world, knowledge?.catalogue?.() ?? null, lvAll.slayer ?? 1), lootOf = lootOfFor(world);
    const preferFight = /^monsters\//.test(chose.key ?? "") ? knowledge?.lookup?.(chose.key)?.name ?? null : null;
    const fightOpts = { awayOf: at => Fighting.overGround(at, here), candidates: bosses.length ? fightFrom.filter(m => !gateOf(m.name)).concat(bosses) : fightFrom, prefer: preferFight, seed: persona.seed ?? observation.name, lootOf };
    // What the monsters it fought drop (wiki tables), or the old table's.
    const dropped = new Set([...Fighting.MONSTERS.flatMap(m => m.loot), ...Object.keys(life?.monsters ?? {}).flatMap(n => lootOf(n))].map(n => String(n).toLowerCase()));
    // Melee, Ranged or Magic (Styles): the style furthest behind, with a kit from what it owns and what the shops sell, every fact from
    // TSPS (sdk.data.item: a bow's ammunition, bonuses, wear requirements; skillMethods: combat spells and their runes; canCast).
    // What it lately failed to buy (no keeper it could reach, or a price it could not pay; Life.unaffordableAfter): the next best instead.
    const membersWorld = () => onMembers;
    const buyFailed = (name, via = "shop") => { if (via === "ge" && life?.unaffordable?.[String(name).toLowerCase()]?.via !== "ge") return false; if ((session.unreachable ?? []).some(n => String(n).toLowerCase() === String(name).toLowerCase())) return true; const e = life?.unaffordable?.[String(name).toLowerCase()]; return Boolean(e) && now - e.at < Life.failedFor(e) && (e.unreachable === true || (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) < e.price); };
    const combat = activity === "combat" || activity === "slayer" ? (() => { try { return combatStyle({ sdk, world, inv, poss, lv, persona, policy, economy, knowledge, wielded, failed: buyFailed, questDone }); } catch (error) { return { style: "melee", error: String(error?.message ?? error).slice(0, 80) }; } })() : null;
    // What its kit uses stays in the bag. Loot is the rest of what they drop.
    const kitNames = Styles.uses(combat, world.methods("magic") ?? []), kitUses = new Set(kitNames.map(n => n.toLowerCase()));
    const loot = [...new Set(inv.filter(i => dropped.has(String(i.name).toLowerCase()) && !/^coins$/i.test(i.name) && !Fighting.FOOD.test(i.name) && !kitUses.has(String(i.name).toLowerCase())).map(i => i.name))];
    // What a fight would be in what it wears, before it goes (Duel.judge): damage dealt and taken, how long its food lasts.
    fightOpts.judge = Duel.judgeFor({ sdk, world, levels: lv, style: combat?.style ?? null, spell: combat?.kit?.spell ?? null, food: Fighting.foodWanted(persona, {}),
        foods: [...inv.map(i => i.name), ...[...(poss.banked ?? new Map())].filter(([, n]) => n > 0).map(([n]) => n)] });
    let fighting = activity === "combat" ? await Fighting.withRoute({
        // A toll on the way (a pass, coins) is bought by the walk itself; anything else is noted, with what lies around it (Places.gate).
        plan: async at => {
            const r = await plan?.(at.x, at.y, at.z ?? 0, REACH);
            return r?.result === "needs-requirements" && Places.itemNeeds((r.needs ?? []).map(n => n.menu + " (" + (n.unmet ?? []).join(", ") + ")").join("; ")) ? { result: "planned" } : r;
        },
        refuse: (far, route) => { places = Places.note(Places.gate(places, far.area.x, far.area.y, now), far.k, false, now); },
        choose: () => Fighting.next({ levels: lv, rules: policy, persona, carried: inv.map(i => i.name), wielded, full: inv.length >= 28, items: loot, area: name => monsterArea(name, undefined, true), farArea: name => monsterArea(name, Infinity, true), places, now, monsters: life?.monsters ?? {}, worn: (sdk.getEquipment?.() ?? []).map(i => i.name), style: combat?.style ?? "melee", ...fightOpts }) ?? { do: "idle", why: "a " + policy.build + " build does not fight" },
    }) : null;
    if (fighting?.do === "fight" && combat) Object.assign(fighting, { style: combat.style, spell: combat.kit?.spell ?? null, ammo: combat.kit?.ammo?.name ?? null });
    const edible = i => Food.edible(i, world.itemId);
    const hasFood = inv.some(edible);
    const has = name => inv.some(i => String(i.name).toLowerCase() === name.toLowerCase());
    // An item a monster drops (a quest's meat, a herb): fight a monster TSPS lists that drops it, at its level and nerve; else the
    // strongest monster it may fight now, to train toward it. Shared by questing and production.
    const fightForItem = (names, item) => {
        // Each monster's combat level (TSPS's fight rows, the first of a name) and the Slayer level the game asks for (the catalogue's).
        const combatOf = new Map(world.methods("attack").filter(m => m.kind === "fight").reverse().map(m => [m.name.toLowerCase(), m.combatLevel]));
        const slayerLevels = new Map(fightCandidates(world, knowledge?.catalogue?.() ?? null, Infinity).map(m => [m.name.toLowerCase(), m.slayerLevel ?? 1]));
        const levelOf = name => combatOf.get(name.toLowerCase()), slayerOf = name => slayerLevels.get(name.toLowerCase()) ?? 1;
        // Only those it may fight (Fighting.mayFight, the rule the fight itself uses), then the nearest first (seen live: Burier went from Lumbridge for a Highwayman, 112 tiles, in the drop table's order, past
        // the chickens 80 tiles off, and found none there): a player goes to the closest place the wiki says drops it.
        // Beyond walking range when none is near: it travels for a quest item rather than train on whatever stands close.
        const step = Fighting.itemFight({ names, item, levelOf, slayerOf, levels: lv, persona, rules: policy, carried: inv.map(i => i.name), here, near: name => monsterArea(name), far: farArea, seen: name => Fighting.inView(sdk.getNearbyNpcs?.({ radius: 32 }) ?? [], name, here) });
        if (step) return step;
        const train = Fighting.next({ levels: lv, rules: policy, persona, carried: inv.map(i => i.name), wielded, full: inv.length >= 28, items: loot, area: name => monsterArea(name, undefined, true), farArea: name => monsterArea(name, Infinity, true), places, now, monsters: life?.monsters ?? {}, ...fightOpts });
        return train?.do === "fight" ? { ...train, why: "trains combat to fight a " + names[0].toLowerCase() + " for " + item.toLowerCase() } : null;
    };
    // An input a gatherer brings (soft clay from its rocks): the lowest gather method TSPS lists for it, at its level, played as Gathering
    // plays a pinned method. Production asks this before it fights for the item (live probe 2026-12-18: an earthen nagua for soft clay).
    const gatherFor = (item, count = 1) => {
        const want = String(item).toLowerCase();
        // A fletched input (javelin shafts) too: chop the logs and cut that product (live probe: fought a tortured gorilla for shafts).
        const m = Registry.forWorld(world).methods.filter(r => ["gather", "fletch", "trap", "trap-site"].includes(r.capability) && r.stage === "executable" && (r.method.quests ?? []).every(questDone) && (r.method.outputs ?? []).some(o => String(o).toLowerCase() === want) && (r.level ?? 1) <= skillLevel(r.skill))
            .sort((a, b) => (a.level ?? 1) - (b.level ?? 1))[0];
        if (!m) return null;
        // Caught in a trap (jerboa tails): Hunter lays it until it has as many.
        if (m.skill === "hunter") {
            const trap = Hunter.next({ world, registry: Registry.forWorld(world), pin: m.name, level: skillLevel("hunter"), poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, policy, wanted: { item, count } });
            return trap.do !== "idle" ? { ...trap, why: trap.why ?? "traps for " + want } : null;
        }
        const fletch = m.capability === "fletch";
        const step = Gathering.next({ world, combat: Fighting.combatLevel(lvAll), skill: fletch ? "woodcutting" : m.skill, pin: m.name, ...(fletch ? { focus: "fletching", levels: { fletching: skillLevel("fletching"), firemaking: skillLevel("firemaking") }, enough: (m.method.inputs ?? []).every(i => inv.filter(x => x.name.toLowerCase() === i.name.toLowerCase()).reduce((n, x) => n + (x.amount ?? 1), 0) >= (i.count ?? 1)) } : {}), level: skillLevel(fletch ? "woodcutting" : m.skill), free: 28 - inv.length, poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, failed: buyFailed, full: inv.length >= 28, items: fletch ? [...new Set(inv.map(i => i.name))] : [], policy, attacked, questDone });
        return step && step.do !== "idle" ? { ...step, why: "gathers " + want + " for " + activity } : null;
    };
    // A Slayer task's monsters (read.slayerTaskMonsters): the nearest TSPS lists that it may fight, as fightForItem, with the loot
    // of their drop tables worth taking (read.drops), for as many kills as the task has left.
    const fightTask = (names, task) => {
        const facts = world.methods("attack") ?? [];
        const known = n => facts.find(m => m.kind === "fight" && m.name.toLowerCase() === String(n).toLowerCase());
        const away = a => Math.max(Math.abs(a.x - here.x), Math.abs(a.y - here.y)) + World.FLOOR_TILES * Math.abs((a.z ?? 0) - (here.z ?? 0));
        // A Wilderness master's task (Krystilia) counts only in the Wilderness (Wiki: Krystilia): her monsters are fought there, never
        // at a safe spawn of the same name, and only by an account whose rules allow the Wilderness.
        const wildOnly = Boolean(task.master) && (world.npcsNamedOffering([task.master], "assignment", here) ?? []).some(a => WILD(a));
        if (wildOnly && !policy.wilderness) return null;
        const areaOf = (name, reach) => !wildOnly ? monsterArea(name, reach) : (World.clusters(sdk, "names", [name.toLowerCase()], here) ?? [])
            .filter(a => WILD(a) && !Places.avoid(places, Places.key("fight", a.x, a.y, name.toLowerCase()), now)).sort((p, q) => away(p) - away(q))[0] ?? null;
        const placed = World.nearFirst(reach => Fighting.taskSites(names.map(known).filter(Boolean), { levels: lv, persona, rules: policy, here, at: m => areaOf(m.name, reach) }), { near: 150 });
        const wornNames = (sdk.getEquipment?.() ?? []).map(i => i?.name).filter(Boolean);
        for (const { m, at } of placed) {
            const step = Fighting.fightFor({ name: m.name, level: m.combatLevel, levels: lv, persona, rules: policy, carried: inv.map(i => i.name), at, need: null });
            if (!step) continue;
            // The gear this monster asks for (TSPS's `needs`, Slayer.kit): worn, taken out or bought before it sets off; a monster
            // whose gear it cannot get is passed over for the next of the task (audit 2026-12-20: an unarmed character accepted a Kurask).
            const kit = Slayer.kit(m.needs, { worn: wornNames, carried: inv.map(i => i.name), banked: policy.bank === false ? [] : [...(poss.banked?.entries?.() ?? [])].filter(([, n]) => n > 0).map(([n]) => world.item(world.itemId(n))?.name ?? n),
                wielded, ammo: combat?.kit?.ammo?.name ?? null, spell: combat?.kit?.spell ?? null, done: questDone, kills: Math.min(task.remaining ?? 1, 30) });
            if (!kit.ok) {
                const gear = { skill: "slayer", preparing: "Slayer gear for " + m.name, forMethod: "slayer" };
                if (kit.equip) return { do: "equip", item: kit.equip, ...gear, why: kit.why };
                if (kit.withdraw) return { do: "withdraw", from: "bank", items: [kit.withdraw], amounts: { [kit.withdraw]: kit.amount ?? 1 }, ...gear, why: kit.why };
                const bought = (kit.get ?? []).filter(n => !buyFailed(n) || !buyFailed(n, "ge")).map(n => Life.toolStep({ tool: n, id: world.itemId?.(n), amount: kit.amount ?? 1, forMethod: "slayer", poss, rules: Life.routesLeft(policy, n, buyFailed), acquire, persona, obtain: knowledge?.route.obtain, places, now, here })
                    ?? (buyFailed(n) ? null : Gathering.shopFor({ world, poss, name: n, forMethod: "slayer" }))).find(s => s?.do === "buy" || s?.do === "withdraw" || s?.do === "fetch");
                if (bought) return { ...bought, ...gear, why: "needs " + (bought.item ?? bought.items?.[0] ?? "gear") + " for " + m.name + ": " + kit.why };
                continue;
            }
            step.needsWorn = kit.keep;
            const table = (() => { try { return world.drops({ npc: m.name }) ?? []; } catch { return []; } })();
            const loot = [...new Set(table.filter(d => !d.tertiary && (/^(bones|coins)$/i.test(d.name ?? "") ? policy.trains?.("prayer") !== false || /^coins$/i.test(d.name) : (world.item(d.id)?.value ?? 0) >= 100)).map(d => d.name))].slice(0, 12);
            return { ...step, loot, kills: Math.max(1, Math.min(task.remaining, 10 + Math.round((persona.patience ?? 50) / 10))), bury: policy.trains?.("prayer") !== false };
        }
        return null;
    };
    // Slayer (Slayer): the task as the client's overlay shows it, a master for its levels, the task's monsters fought as combat is.
    const slayerStep = activity === "slayer" ? (() => { try {
        const task = sdk.getSlayerTask?.() ?? null;
        if (task == null) return { do: "idle", why: "this SDK cannot show a Slayer task (read.getSlayerTask)", skill: "slayer" };
        // The masters: the NPCs whose menu offers Assignment, with what it learned of each (Slayer.mastersAfter).
        const masters = Slayer.mastersFrom(Slayer.assigners(world.npcKeys("nameOptions")), life?.slayerMasters ?? {});
        const where = m => { const at = world.npcsNamedOffering(m.names ?? [m.name], "assignment", here)?.[0] ?? null;
            return at && (membersWorld() || !(sdk.membersArea?.(at.x, at.y) ?? false)) && (policy.wilderness || !WILD(at)) && !Places.avoid(places, Places.key("slayer", at.x, at.y, m.name.toLowerCase()), now) ? at : null; };
        return Slayer.next({ pin: chose.methodKey && /^slayer:task:/.test(chose.methodKey) ? Registry.forWorld(world).methods.find(m => m.key === chose.methodKey)?.method.at?.npcs ?? null : null, task, masters, combat: Fighting.combatLevel(lvAll), slayer: lvAll.slayer ?? 1, rules: policy, where, monsters: t => sdk.slayerTaskMonsters?.(t) ?? [], fight: fightTask });
    } catch (error) { return { do: "idle", why: "slayer: " + String(error?.message ?? error).slice(0, 80), skill: "slayer" }; } })() : null;
    if (slayerStep?.do === "fight") { fighting = slayerStep; if (combat) Object.assign(fighting, { style: combat.style, spell: combat.kit?.spell ?? null, ammo: combat.kit?.ammo?.name ?? null }); }
    // A quest from Quest Helper's steps: ask the client's panel (actions.questHelper), play the step it shows (Helper.stepFor).
    const mineTrip = (ore, amount, why) => Gathering.mineFor({ world, ore, level: skillLevel("Mining"), here, places, now, minutes: amount > 10 ? 4 : 2, why });
    let helperStep = null, helperItems = null;
    if (activity === "questing" && chose.helperQuest) {
        if (typeof actions?.questHelper !== "function") helperStep = { do: "idle", why: "this SDK has no Quest Helper (actions.questHelper)" };
        else {
            const catalog = (sdk.getQuestHelper?.()?.catalog?.quests) ?? [];
            const key = Helper.keyFor(chose.helperQuest, catalog) ?? String(chose.helperQuest).replace(/^quests\//, "").replace(/-/g, "_");
            const askGuide = async () => Questing.orNearer(actions, key, await actions.questHelper(key, { timeoutTicks: 60, radius: Questing.scene(here) }).catch(error => ({ success: false, message: String(error?.message ?? error) })).then(Town.noteGuide));
            const first = await askGuide();
            const name = catalog.find(q => q.questKey === key)?.name ?? first?.result?.questProgress?.find?.(q => q.questKey === key)?.name ?? key;
            const answer = await Questing.resync({ sdk, actions, asked: first, name, ask: askGuide, synced: session.synced });
            // Items it finds no way to get just now: what the guide leaves out is done without, too.
            const lostNow = new Set();
            const told = () => Helper.toldOn(answer.result, key, life?.questLog?.[key], here, id => sdk.getVarbit?.(id), { varpOf: id => sdk.getVarp?.(id) ?? 0, before: session.guided?.[key] ?? null, has, worn: n => (poss.holds?.(n)?.worn ?? 0) > 0, lies: id => (sdk.getGroundItems?.({ radius: 15 }) ?? []).some(i => i.id === id), sees: id => (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).some(l => l.id === id), seesNpc: id => (sdk.getNearbyNpcs?.({ radius: 20 }) ?? []).some(n => n.id === id && (n.hitpoints ?? 1) > 0), countId: id => inv.filter(i => i.id === id).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0), count: n => inv.filter(i => String(i.name).toLowerCase() === String(n).toLowerCase()).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0), without: n => lostNow.has(n) });
            const asked = answer?.result ? { ...answer, result: told() } : answer;
            if (asked?.success) (session.guided ??= {})[key] = asked.result; // the guide's step of before, for the next time it is asked (Helper.toldOn)
            // Held means carried or worn; the bank is the next place it looks (Helper.getFrom).
            const holds = n => has(n) || (poss.holds?.(n)?.worn ?? 0) > 0;
            // How many it holds (carried and worn): a step that asks for six is not met by one.
            const heldCount = n => inv.filter(i => String(i.name).toLowerCase() === String(n).toLowerCase()).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0) + (poss.holds?.(n)?.worn ?? 0);
            const countId = id => [...inv, ...(sdk.getEquipment?.() ?? [])].filter(i => i?.id === id).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0);
            // Before it starts: what the overview lists, got first (Helper.prep); an item it finds no way to get is not waited for.
            const noWay = new Set();
            // The bank, then a spawn, shop or the Exchange (quest items may come off it), then gathered, then a monster that drops it
            // (world.drops, fightForItem: the nearest it can fight), as Production gets a material.
            const droppedBy = item => { try { return [...new Set((world.drops?.({ item }) ?? []).map(d => d.npc?.name).filter(Boolean))]; } catch { return []; } };
            const getting = s => {
                if (s?.do !== "qh-get") return null;
                const seen = Questing.lying({ step: s, ground: sdk.getGroundItems?.({ radius: 15 }) ?? [], fails: Questing.failsAt(life?.questLog, s) });
                if (seen || s.exact) return seen;
                const buyNow = () => questBuy({ item: s.item, count: s.count ?? 1, guide: buyGuide(s.ids?.[0]), coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), rules: policy, unaffordable: life?.unaffordable, now });
                const got = Helper.getFrom(s, poss, policy, id => world.item?.(id)?.name) ?? Helper.askGiver(s) ?? Life.toolStep({ tool: s.item, id: s.ids?.[0], forMethod: "questing", poss, rules: policy, acquire, persona, obtain: knowledge?.route.obtain, places, now, here, skipShop: (session.unreachable ?? []).some(n => String(n).toLowerCase() === String(s.item).toLowerCase()), shopTiles: keepers => nearestKeepers(sdk, keepers, here, places, now, s.item, policy.wilderness)[0]?.d ?? null, buyNow })
                // Small change to it: bought on the Exchange rather than gathered or fought for (2026-12-23: accounts with 9M hunted dwarves for two iron bars).
                    ?? buyNow()
                    ?? gatherFor(s.item, heldCount(s.item) + (s.count ?? 1))
                // A shop that stocks it under one of its items' own names, paid from every coin it has, as Questing.next's getItem does
                // (seen live: 7 bots at A Ruff Situation's stuffed dog found "no way" to get "Needle or costume needle").
                    ?? Helper.itemNames(s, id => world.item?.(id)?.name).map(name => Gathering.shopFor({ world, poss: { ...poss, coins: { ...poss.coins, spendable: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) } }, name, forMethod: "questing" })).map(s => Helper.canBuy(s, session.unreachable)).find(Boolean)
                    ?? Questing.anotherKind({ step: s, nameOf: id => world.item?.(id)?.name ?? null, price: buyGuide, buy: (item, guide) => questBuy({ item, count: s.count ?? 1, guide, coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), rules: policy, unaffordable: life?.unaffordable, now }) });
                if (got) return got;
                const names = policy.combat === false ? [] : droppedBy(s.item);
                const fought = names.length ? fightForItem(names, s.item) : null;
                return fought ? { ...fought, skill: fought.skill ?? "combat", questNeeds: [s.item], why: fought.why ?? "kills for " + s.item.toLowerCase() } : null;
            };
            const nameOf = id => { try { return world.item(id)?.name ?? null; } catch { return null; } };
            const slotOf = id => { try { const s = world.item(id)?.equipSlot; return Number.isInteger(s) && s >= 0 ? s : null; } catch { return null; } };
            // Whether it stacks: the item's own data when the SDK gives it, else what the bag shows (one item over several slots does not).
            const stacks = id => { const known = (() => { try { return world.item(id)?.stackable; } catch { return undefined; } })(); return Helper.stacksBy(known, inv.filter(i => i.id === id).length); };
            helperItems = { all: Helper.holding(asked?.result, { nameOf, quest: key }), step: Helper.holding(asked?.result, { nameOf, quest: key, stepOnly: true }) };
            const room = 28 - inv.length;
            const bookOn = (() => { try { return sdk.spellbook?.(sdk.self()) ?? null; } catch { return null; } })();
            const prepNow = () => Helper.prep(asked.result, { made: life?.questLog?.[key]?.made, room, questKey: key, questName: name, has: holds, count: heldCount, countId, nameOf, slotOf, stacks, skip: n => noWay.has(n), done: questDone, book: bookOn });
            let ready = asked?.success ? prepNow() : null;
            for (let i = 0; i < 6 && ready?.do === "qh-get"; i++) {
                const got = getting(ready);
                if (got) { ready = { ...got, quest: key, questName: name, why: ready.why }; break; }
                noWay.add(ready.label ?? ready.item);
                ready = prepNow();
            }
            if (ready?.do === "qh-get") ready = null;
            const lost = new Set();
            const stepNow = () => Helper.stepFor(asked.result, { room, questKey: key, questName: name, has: holds, count: heldCount, countId, nameOf, slotOf, stacks, without: (n, item) => Helper.goesWithout({ here, name: n, item, lost, cooling: (life?.homeCooldown ?? 0) > now }), wears: ids => Questing.wearsOf(inv, ids) });
            helperStep = ready ?? (asked?.success ? Helper.forBook(asked.result, { questKey: key, questName: name, book: bookOn }) ?? stepNow() : { do: "idle", qh: "unavailable", why: "Quest Helper: " + String(asked?.message ?? "no answer").slice(0, 100) });
            helperStep = Questing.lighten({ step: helperStep, bag: inv, worn: sdk.getEquipment?.() ?? [] }) ?? helperStep;
            const paper = asked?.success && policy.bank !== false && !Questing.bankless(life?.questLog?.[key]) ? Questing.onPaper(asked.result, inv, { nameOf }) : [];
            const notes = paper.filter(n => inv.some(i => i.name === n && stacks(i.id)));
            const burn = asked?.success ? Questing.lightUp({ step: { quest: key, questName: name, helperQuest: true, skill: "questing" }, result: asked.result, inv, nameOf, stacks }) : null;
            if (burn) helperStep = burn.do === "qh-get" ? getting(burn) ?? helperStep : burn;
            if (notes.length) helperStep = { do: "bank", items: notes, keepers: [], notes: true, forMethod: "questing", skill: "questing", helperQuest: true, quest: key, questName: name, why: "banks its noted " + notes.join(", ").toLowerCase() + " to take it out as items for " + name };
            // What the one it talks to asked for, which the guide does not name (Forgettable Tale's Rowdy dwarf, the bar a gate's guard lets it by for): got as any item is.
            const wants = life?.questLog?.[key]?.wants ?? null, names = Questing.askedNames(wants);
            const wanted = wants && /^qh-(npc|loc|walk|use)$/.test(helperStep.do) && !names.some(n => holds(n) && heldCount(n) >= Questing.askedCount(wants)) ? names.map(n => world.itemId(n)).find(id => id != null) : null;
            if (wanted != null) helperStep = getting({ ...helperStep, do: "qh-get", item: world.item(wanted)?.name ?? wants, ids: [wanted], count: Questing.askedCount(wants), why: "was asked for " + wants + " for " + name }) ?? helperStep;
            // Several it was told to gather, one after another (Fairytale I's three for the Nature Spirit).
            for (const n of Helper.unnamed(asked?.result) && /^qh-(npc|loc|walk|use)$/.test(helperStep.do) ? life?.questLog?.[key]?.list ?? [] : []) {
                const called = Questing.askedNames(n), id = called.some(holds) ? null : called.map(c => world.itemId(c)).find(i => i != null);
                const got = id == null ? null : getting({ ...helperStep, do: "qh-get", item: world.item(id)?.name ?? n, ids: [id], count: 1, why: "was told to gather " + n + " for " + name });
                if (got) { helperStep = got; break; }
            }
            const forWay = Questing.wayItem(helperStep, life, { count: heldCount, itemId: n => world.itemId(n) });
            if (forWay) helperStep = getting(forWay) ?? helperStep;
            const owed = Questing.owedNow(helperStep, life?.questLog?.[key], holds), owedId = owed.name ? world.itemId(owed.name) : null;
            helperStep = (owedId != null ? getting({ ...helperStep, do: "qh-get", item: owed.name, ids: [owedId], count: 1, why: "fetches " + owed.name + ", asked for where no bank is, for " + name }) : null) ?? owed.step;
            // An item the step needs: out of its bank if it is there, else got as any item is (a spawn, a shop, the Grand Exchange).
            // One it finds no way to get is handed over on the way, or lies where the step points: the step is played without it (Clock
            // Tower's cogs, the Child's blanket: held for days on "no way found to get", seen live).
            // With next to no coins the item is only too dear: it says so, and earns them first (the earning below).
            const penniless = (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) < 100;
            for (let i = 0; i < 8 && helperStep.do === "qh-get"; i++) {
                const got = getting(helperStep);
                if (got) { helperStep = got; break; }
                if (penniless) { helperStep = { ...helperStep, do: "idle", why: "no way found to get " + helperStep.item + " for " + name }; break; }
                lost.add(helperStep.label ?? helperStep.item); lostNow.add(helperStep.item);
                if (asked?.success) asked.result = told();
                helperStep = asked?.success ? stepNow() : { ...helperStep, do: "idle", why: "no way found to get " + helperStep.item + " for " + name };
            }
            // Told to buy them on the Exchange: bought, or the coins earned (seen live: 6 of 10 wooden cats, 2,840 coins, the step tried 300 times).
            helperStep = toldToBuy({ step: helperStep, itemOf: n => { const id = world.itemId(n) ?? world.itemId(n[0].toUpperCase() + n.slice(1)); return id == null ? null : { id, name: nameOf(id) ?? n }; }, guide: buyGuide, count: id => poss.holds?.(nameOf(id))?.total ?? countId(id), carried: countId, coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), rules: policy }) ?? helperStep;
            // Gone each time it came for it, and there is another way to one: a bank, a shop, the Exchange.
            const elsewhere = Questing.gotElsewhere({ step: helperStep, fails: Questing.failsAt(life?.questLog, helperStep), ground: sdk.getGroundItems?.({ radius: 15 }) ?? [], nameOf });
            if (elsewhere) helperStep = getting(elsewhere) ?? helperStep;
            if (/^qh-/.test(helperStep?.do ?? "") && (Words.fightAhead(helperStep.why, asked?.result?.overview?.combatRequirements ?? [], asked?.result?.activeStep?.recommended ?? []) || Questing.packsFood({ step: helperStep, log: life?.questLog?.[helperStep.quest], here: sdk.location(sdk.self()) }))) helperStep = { ...helperStep, fightAhead: true, ...(Questing.feedsFriend(helperStep) ? { feeds: Questing.feedsFriend(helperStep) } : {}) };
            if (Questing.fellLately(life?.questLog?.[helperStep?.quest])) helperStep = { ...helperStep, fellHere: true };
            helperStep = Questing.startsFight(helperStep, Fighting.combatLevel(lvAll), asked?.result?.overview?.combatRequirements ?? []);
            helperStep = Questing.roused(helperStep, sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], sdk.getPlayer?.()?.index);
            // An NPC it points at with no place ("the bartender in the Blue Moon Inn"): the nearest the map has of the name the words give.
            helperStep = Questing.whereItLives(helperStep, { here, npcs: sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], names: world.npcKeys?.("names") ?? [], npcsNamed: n => world.npcsNamed(n, here) });
            helperStep = Questing.toFire({ step: helperStep, inv }) ?? helperStep;
            // Done at any furnace, anvil, range or wheel: the nearest the map has.
            if (helperStep?.station) {
                const spot = Questing.stationSite({ station: helperStep.station, wild: WILD, sites: (n, at) => world.sites(n, at, 8, { anyFloor: true }), here: onMap(sdk, here), done: questDone, tries: Questing.failsAt(life?.questLog, helperStep) });
                if (spot) helperStep = { ...helperStep, at: spot };
            }
            if (helperStep && !helperStep.quest) helperStep = { ...helperStep, quest: key, questName: name };
            helperStep = Questing.remake({ log: life?.questLog?.[key], step: helperStep, held: inv.map(i => i.name) }) ?? helperStep;
            helperStep = Helper.overFirst({ step: helperStep, here: onMap(sdk, here), varbitOf: id => sdk.getVarbit?.(id) }) ?? helperStep;
            helperStep = Questing.fireGone(helperStep, { locs: sdk.getNearbyLocs?.({ radius: 20 }) ?? [], inv }) ?? helperStep;
            helperStep = Questing.getAgain({ step: helperStep, log: life?.questLog?.[key], held: inv.map(i => i.name), locs: sdk.getNearbyLocs?.({ radius: 40 }) ?? [] }) ?? helperStep;
            helperStep = Questing.castBeside({ step: helperStep, inv, here: onMap(sdk, here), locs: sdk.getNearbyLocs?.({ radius: 20 }) ?? [], sites: (n, at) => world.sites(n, at, 8) }) ?? helperStep;
            helperStep = Questing.bloomFor({ step: helperStep, inv, here: onMap(sdk, here), sites: (n, at) => world.sites(n, at, 8), tries: Questing.triesOf(life, key) }) ?? helperStep;
            const can = Questing.fillCan({ step: helperStep, inv, tries: Questing.triesOf(life, key), here: onMap(sdk, here), sites: at => world.sitesNamed(["Fountain", "Sink", "Well", "Waterpump", "Water pump"], at, 8) ?? [] });
            if (can) helperStep = (can.do === "qh-get" ? getting({ ...can, ids: [world.itemId(can.item)] }) : can) ?? helperStep;
            const sow = Questing.replant({ step: helperStep, inv, locs: sdk.getNearbyLocs?.({ radius: 15 }) ?? [] });
            if (sow) helperStep = (sow.do === "qh-get" ? getting({ ...sow, ids: [world.itemId(sow.item)] }) : sow) ?? helperStep;
            const pouch = Questing.fillPouch({ step: helperStep, inv, itemId: n => world.itemId(n) });
            if (pouch) helperStep = (pouch.do === "qh-get" ? getting({ ...pouch, ids: [world.itemId(pouch.item)] }) : pouch) ?? helperStep;
            helperStep = Questing.orElse({ step: helperStep, log: life?.questLog?.[key] }) ?? helperStep;
            helperStep = Questing.toAltar({ step: helperStep, inv, worn: sdk.getEquipment?.() ?? [], rows: world.methods("runecrafting") ?? [] }) ?? helperStep;
            helperStep = Questing.wayBack({ log: life?.questLog?.[key], step: helperStep, here: onMap(sdk, here), held: inv.map(i => i.name) }) ?? helperStep;
            helperStep = Questing.crossBack({ log: life?.questLog?.[key], step: helperStep, here: onMap(sdk, here) }) ?? helperStep;
            helperStep = Questing.furtherOn({ log: life?.questLog?.[key], step: helperStep, seen: sdk.getNearbyLocs?.({ radius: 12 }) ?? [], here });
            helperStep = Questing.toNamedPlace({ log: life?.questLog?.[key], step: helperStep });
            helperStep = Questing.besideMark({ step: helperStep, fails: Questing.failsAt(life?.questLog, helperStep) });
            helperStep = Questing.pastMaze({ step: helperStep, sites: n => world.sites(n, onMap(sdk, here), 6), fails: Questing.failsAt(life?.questLog, helperStep) });
            helperStep = Questing.pastThem({ log: life?.questLog?.[key], step: helperStep, npcs: sdk.getNearbyNpcs?.({ radius: 15 }) ?? [] }) ?? helperStep;
            helperStep = Questing.mineFirst({ step: helperStep, held: inv.map(i => i.name), mine: mineTrip }) ?? helperStep;
            // The catalogue entry it plays, on every step of it (an errand for an item too): a death there is that quest's (questCombatAfter).
            if (helperStep) helperStep = { ...helperStep, entry: chose.helperQuest };
        }
        // Quest Helper has no step it can play (no answer, an item with no way to get it): a quest Questing walks through itself plays that.
        const own = helperStep?.do === "idle" ? Object.entries(Questing.QUESTS).find(([, q]) => q.key === chose.helperQuest)?.[0] : null;
        if (own) { chose = { ...chose, quest: own }; helperStep = null; }
    }
    const questing = helperStep ?? (activity === "questing" ? (Questing.next({ quest: chose.quest ?? null, skip: (id, q) => (life?.questCombat?.[q.key] ?? 0) > Fighting.combatLevel(lvAll), count: n => inv.filter(i => String(i.name).toLowerCase() === n.toLowerCase()).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0),
        started: k => Boolean(life?.questsStarted?.[k]), done: questDone, has, mining: skillLevel("Mining"), held: n => (life?.questMarks ?? []).includes(n),
        hasPickaxe: () => inv.some(i => Questing.PICKAXE.test(i.name)) || (sdk.getEquipment?.() ?? []).some(i => Questing.PICKAXE.test(i?.name ?? "")),
        mine: mineTrip,
        // The quest's varp as the client was sent it; NPCs and locs where the map places them; a fight with TSPS's level for the monster,
        // else the strongest monster it may fight now, to train toward it.
        varp: id => sdk.getVarp?.(id) ?? 0,
        worn: n => (sdk.getEquipment?.() ?? []).some(i => String(i?.name ?? "").toLowerCase() === n.toLowerCase()),
        where: npc => world.npcsNamed([npc], here)?.[0] ?? null,
        site: loc => world.sites(loc, here, 1, { anyFloor: true })[0] ?? null,
        fight: fightForItem,
        // The economy's routes, else a shop the game lists that stocks it (sdk.read.shops), paid from every coin it has: a quest item is
        // needed, not a luxury (seen live: a bot asked Fred for shears 6 times; the economy knew no route, general stores sell them for 1).
        // The bank first (Helper.getFrom: what it holds there, or a bank it has not seen whole), as a Quest Helper step's item is (live
        // 2026-12-21: 50 quest bots with an Egg banked went to buy one, found no shop and gave Cook's Assistant up).
        stored: n => poss.holds?.(n)?.banked ?? 0,
        getItem: (name, id, quest = {}) => Helper.getFrom({ do: "qh-get", item: name, count: 1, quest: quest.quest, questName: quest.questName ?? "a quest" }, poss, policy) ?? Life.toolStep({ tool: name, id, forMethod: "questing", poss, rules: policy, acquire, persona, obtain: knowledge?.route.obtain, places, now, here, skipShop: (session.unreachable ?? []).some(n => String(n).toLowerCase() === String(name).toLowerCase()), shopTiles: keepers => nearestKeepers(sdk, keepers, here, places, now, name, policy.wilderness)[0]?.d ?? null,
            buyNow: () => questBuy({ item: name, guide: buyGuide(id), coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), rules: policy, unaffordable: life?.unaffordable, now }) })
            ?? questBuy({ item: name, guide: buyGuide(id), coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), rules: policy, unaffordable: life?.unaffordable, now })
            ?? Gathering.shopFor({ world, poss: { ...poss, coins: { ...poss.coins, spendable: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) } }, name, forMethod: "questing" }) })
        ?? { do: "idle", why: "no quest left that it plays" }) : null);
    // A selling trip (Selling.trip) from its stock: bag and bank (the last look in its bank), less what it keeps, priced from the
    // Exchange's quote and the item's value. Only an account that banks and may use the Exchange. `first`: items that lead the trip.
    const sellingTrip = ({ between = false, needCoins = 0, first = [] } = {}) => {
        if (policy.bank === false || !policy.exchange || chose?.activity === "questing") return null;
        try {
            const names = new Map();
            for (const i of inv) names.set(String(i.name).toLowerCase(), { name: i.name, carried: (names.get(String(i.name).toLowerCase())?.carried ?? 0) + (i.amount ?? i.count ?? 1), banked: 0 });
            for (const [n, c] of poss.banked ?? new Map()) { const k = String(n).toLowerCase(); const e = names.get(k) ?? { name: world.item(world.itemId(n))?.name ?? n, carried: 0, banked: 0 }; e.banked = c; names.set(k, e); }
            const quoteOf = n => { const id = world.itemId(n); const p = id != null ? economy?.acquire?.plan?.(id, n, { coins: 1e9, persona, owned: false }) : null;
                return (p ? [p.route, ...(p.alternatives ?? [])] : []).find(r => r?.via === "ge")?.price ?? guidePrice(id); };
            const st = Selling.stock({ items: [...names.values()], keep: n => keepFor(n), // Food is kept, unless it holds far more than it will eat (seen live: a bot banked 293 shrimps and had 2 coins).
                skip: n => Places.avoid(places, Places.key("sell", 0, 0, n), now) || (Fighting.FOOD.test(n) && ((names.get(String(n).toLowerCase())?.carried ?? 0) + (names.get(String(n).toLowerCase())?.banked ?? 0)) <= 50) || /^coin pouch$/i.test(n),
                priceOf: n => { const q = quoteOf(n); return q ? { quote: q, value: world.shopValue(world.itemId(n)) ?? 0 } : null; },
                min: Selling.minWorth({ coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), urgent: needCoins > 0 }) });
            const lead = first.map(f => st.find(s => s.name.toLowerCase() === String(f).toLowerCase())).filter(Boolean);
            const ordered = [...lead, ...st.filter(s => !lead.includes(s))];
            return Selling.trip({ stock: ordered, persona, slots: membersWorld() ? Exchange.SLOTS.members : Exchange.SLOTS.free, needCoins, between });
        } catch { return null; }
    };
    // One rule for what it keeps rather than sells (Account.keeps): what a skill it is keen on uses, what a quest it has started needs.
    // And what Quest Helper says its unfinished quests need (Questing.helperNeeds: kept, and picked up from a kill: Imp Catcher's beads).
    const helperNeeds = Questing.helperNeeds(life?.questHelper ?? {}, id => world.item(id)?.name ?? null, n => (poss.holds?.(n)?.carried ?? 0) + (poss.holds?.(n)?.banked ?? 0) + (poss.holds?.(n)?.worn ?? 0));
    const questNeeds = [...new Set([...Object.values(Questing.QUESTS).filter(q => life?.questsStarted?.[q.key] && !questDone(q.name)).flatMap(q => [...(q.needs ?? []), ...(q.marks ?? [])]), ...helperNeeds])]; // and what a step of it made (marks: the enchanted meats)
    const keepForAccount = Account.keeps({ world, levels: lvAll, rules: policy, persona, needs: questNeeds, has: n => poss.has(n), method: chose.methodKey ? Registry.forWorld(world).methods.find(m => m.key === chose.methodKey)?.method ?? null : null });
    // Its best gear sets (Gear.keepSet: per style and slot, what it can wear now and the best it owns) are never sold, whatever errand needs coins.
    const bestGear = (() => { try {
        const ids = [...(sdk.getEquipment?.() ?? []).map(i => i?.id), ...inv.map(i => i?.id), ...[...(poss.banked?.keys?.() ?? [])].map(n => world.itemId(n))].filter(id => id != null && id > 0);
        return Gear.keepSet({ owned: [...new Set(ids)].map(id => world.item(id)).filter(Boolean), canWear: id => world.canWear(lvAll, id, questDone) });
    } catch { return new Set(); } })();
    const keepFor = n => keepForAccount(n) || (bestGear.has(String(n ?? "").toLowerCase()) ? "its best gear" : null);
    // For sale when a fighter needs coins: the old surplus (hides, feathers, onions, gems) and anything a gathering or smithing method makes.
    const saleMemo = new Map();
    // Where this run last saw the NPC a Quest Helper follow step names (by the step's text), so a new attempt looks there first.
    const forSale = n => { if (!saleMemo.has(n)) saleMemo.set(n, Fighting.SURPLUS.test(n) || Gathering.isProduct(world, n)); return saleMemo.get(n); };
    const lifeStep = (extra = {}) => Life.next({ failed: buyFailed, itemId: n => world.itemId(n),
        alternativeShops: (name, keepers, alternatives) => {
            if ((session.unreachable ?? []).some(n => n.toLowerCase() === name.toLowerCase())) return [];
            const remembered = life?.unaffordable?.[name.toLowerCase()];
            if (!remembered?.unreachable) return [];
            const listed = (world.shops?.({ item: name }) ?? []).filter(s => !s.currency || /^coins?$/i.test(s.currency))
                .flatMap(s => (s.keepers ?? []).map(k => k.name ?? k));
            const scoped = Object.keys(places).some(k => k.startsWith("shop:") && k.endsWith(":" + name.toLowerCase()) && Places.avoid(places, k, now));
            const sellers = [...new Set([...keepers, ...alternatives, ...listed])];
            return [...new Set(nearestKeepers(sdk, sellers, here, places, now, name, policy.wilderness)
                .filter(k => scoped || !keepers.includes(k.keeper))
                .map(k => k.keeper))];
        }, keep: keepFor, policy, attacked, level, sections, poss, persona, obtain: knowledge?.route.obtain, acquire, priceOf: rememberedPrice, here, places, now, full: inv.length >= 28, raw, cooked, cookedCount: inv.filter(extra.forFood ? edible : item => Cooking.isCooked(item.name)).length,
        // The bag as it is: raw fish it can cook by the item, empty slots by the slot; a hurry (hurt, or the session nearly over) cooks what it has.
        rawCount: inv.filter(item => Cooking.cookable([item.name], cookLevel).length && !questRaw.has(item.name.toLowerCase())).length, free: 28 - inv.length, hurry: lowHealth || (session?.left ?? Infinity) < 2,
        bankedRaw: Cooking.FOOD.reduce((t, f) => t + (poss.holds?.(f.raw)?.banked ?? 0), 0), draining: life?.batch === "cooking", cookLevel, likes: persona.likes ?? {},
        spotKnown: (kind, ids) => !kind || ((ids?.length ? World.clusters(sdk, "ids", ids.map(String), here) : World.clusters(sdk, "fishingSpots", [kind], here)) ?? []).some(s => (policy.wilderness || !WILD(s)) && !Places.unsafeApproach(places, here, s, now) && !Places.avoid(places, Places.key("spot", s.x, s.y, kind + ":" + (s.z ?? 0)), now) && !Places.gatedNear(places, s.x, s.y, now)), ...extra });
    // Ready to fight? Food in the bag first: take banked food out, else fish and cook for it (the life loop), then go.
    // Armed first (a weapon from the bank, a spawn or a shop), then fed.
    const melee = (combat?.style ?? "melee") === "melee";
    // Ready for a fight: a weapon, worn gear, room and food, for whatever fight comes (training, a quest's or an item's drop, a task):
    // a player gears up before any fight (owner, 2026-12-20: "when bots decide to fight things... they should actually use eq").
    // Food it carries as notes (the Grand Exchange hands a bought lot over noted), which it cannot eat (Fighting.supply): food never
    // stacks, so a slot of more than one is notes, and a single note is the food's id plus one (the cache's note follows its item).
    const noShot = Questing.spentBow({ name: wielded }, sdk.getEquipment?.() ?? [], inv); // a bow with nothing to shoot is no weapon
    const meleeDef = n => { try { const d = world.item(world.itemId(n)); return d && d.equipSlot === Gear.SLOT.weapon && Array.isArray(d.bonuses) && Gear.weaponStyle(d) === "melee" ? d : null; } catch { return null; } };
    let dressing = false; // bare after a death: the gear it can pay for before a bronze blade
    const armingNow = () => {
        if (dressing) return null;
        // Melee weapons by the game's definition of the item (meleeDef): the ones its bank holds that it may wield, scored as gear is.
        const bankedWeapons = policy.bank === false ? [] : [...(poss.banked?.entries?.() ?? [])].filter(([, n]) => n > 0).map(([name]) => meleeDef(name)).filter(d => d && (!d.members || membersWorld()) && world.canWear(lv, d.id, questDone)).map(d => ({ name: d.name, score: Gear.score(d, "melee") }));
        return Fighting.arm({ carried: inv.map(i => i.name), wielded: noShot ? null : wielded, attack: lv.attack ?? 1, banked: n => poss.holds?.(n)?.banked ?? 0, rules: policy, isWeapon: n => Boolean(meleeDef(n)), bankedWeapons,
            route: w => Life.toolStep({ tool: w.name, id: w.id, forMethod: "combat", poss, rules: Life.routesLeft(policy, w.name, buyFailed), acquire, persona, obtain: knowledge?.route.obtain, places, now, here }) });
    };
    const prepFor = fighting => {
        const arming = fighting?.do === "fight" && melee ? armingNow() : null;
        // Between trips: better gear for the style it fights with (Gear), as a player keeps a list for its levels: wear what it carries, take
        // out what it banked, else buy it (a shop, the Exchange) or hunt the monster that drops it, whichever costs it less (owner, 2026-12-20:
        // "even hunting items that can be bought sometimes can make players money or get upgrades"). Other styles' gear stays in the bank.
        // Also with food in the bag: a fighter nearly always carries some, so "no food" kept every bot in no armour (seen live: LpFight
        // 8299, 3990 coins, wore a Bronze pickaxe and nothing else; Mid 3 at combat 57 wore only a bow).
        const gearing = fighting?.do === "fight" && !arming ? (() => { try {
            const reach = Fighting.combatLevel(lv) + 2;
            // The monsters it may fight (TSPS's levels), the strongest first: their tables hold the gear worth hunting at its level.
            const monsters = [...new Set((world.methods("attack") ?? []).filter(m => m.kind === "fight" && (m.combatLevel ?? Infinity) <= reach && (!m.members || membersWorld()) && fightOpts.judge({ name: m.name, level: m.combatLevel })?.fit !== false).sort((a, b) => (b.combatLevel ?? 0) - (a.combatLevel ?? 0)).map(m => m.name))].slice(0, 25);
            const gePrice = id => { const name = world.item(id)?.name; const p = name ? economy?.acquire?.plan?.(id, name, { coins: 1e9, persona, owned: false }) : null;
                // The Exchange's guide when the economy has no quote (it rarely has one for armour): a player sees that price on the Exchange.
                return (p ? [p.route, ...(p.alternatives ?? [])] : []).find(r => r?.via === "ge" && policy.routes(r))?.price ?? (policy.routes({ via: "ge" }) ? guidePrice(id) : null); };
            // Bought in one place, not in the other (GEAR_SHOPPING's names); what it owns is another matter.
            const failedGear = (n, via) => (via ? buyFailed(n, via) : false) || Places.avoid(places, Places.key("gear", 0, 0, via ? n + " " + via : n), now);
            const { worn, candidates } = Gear.gather({ resting: where => Places.avoid(places, GEAR_SHOPPING[where], now), shopValue: world.shopValue, item: world.item, itemId: world.itemId, worn: sdk.getEquipment?.() ?? [], carried: inv, banked: policy.bank !== false ? [...(poss.banked?.entries?.() ?? [])] : [],
                shops: world.allShops?.() ?? [], monsters: policy.combat === false ? [] : monsters, drops: npc => world.drops({ npc }), gePrice, failed: failedGear,
                market: policy.routes({ via: "ge" }) ? Gear.MARKET.map(n => world.itemId(n)).filter(id => id != null) : [] });
            const g = Gear.next({ level: Fighting.combatLevel(lv), locked: [...(fighting?.needsWorn ?? []), ...Questing.neededHere(here)], style: combat?.style ?? "melee", worn, candidates: candidates.filter(c => !(["carried", "bank"].includes(c.where) && failedGear(c.def.name))), canWear: id => world.canWear(lv, id, questDone),
                coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) - reserve({ persona }).coins, members: membersWorld(), persona });
            if (!g) return null;
            // A hunt is a fight for the item at the likeliest monster it may fight (fightForItem), as a quest's drop is.
            // Only a fight at that monster: fightForItem falls back to training on anything (seen live: Mid 5 "hunted" an Amulet of avarice on cows).
            if (g.do === "hunt") { const f = fightForItem([g.npc], g.item); return f && String(f.target ?? "").toLowerCase() === String(g.npc).toLowerCase() ? { ...f, gear: g.gear, hunting: g.item, why: g.why } : null; }
            if (g.do === "buy") return { ...g, amount: 1, ...(g.via === "ge" ? { implemented: true } : {}) };
            return g;
        } catch (error) { return null; } })() : null;
        const dressed = Object.fromEntries((sdk.getEquipment?.() ?? []).map(i => [Gear.SLOTS.find(s => Gear.SLOT[s] === world.item(i?.id)?.equipSlot), i]));
        const upgrading = fighting?.do === "fight" && melee && !arming && !Gear.fightsFirst(Fighting.combatLevel(lv), dressed) ? Fighting.upgrade({ wielded, attack: lv.attack ?? 1, carried: inv.map(i => i.name),
            coins: poss.coins.carried ?? 0, bankedCoins: poss.coins.banked ?? 0, banked: poss.banked, rules: policy, persona,
            // A shop that sells it (its keepers and price from the economy package), whatever it carries now: it may sell surplus to pay.
            route: w => { const plan = economy?.acquire?.plan?.(w.id, w.name, { coins: 1e9, persona, owned: false, obtain: knowledge?.route.obtain });
                const r = plan ? [plan.route, ...(plan.alternatives ?? [])].find(r => r && r.via === "shop" && r.keepers?.length && policy.routes(r)) : null;
                return r ? { do: "buy", item: w.name, amount: 1, via: "shop", keepers: r.keepers, price: r.price ?? null, forMethod: "combat" } : null; },
            priceOf: w => { const p = rememberedPrice(w.id); return typeof p === "number" ? p : p?.buy ?? null; }, unsellable: n => Places.avoid(places, Places.key("sell", 0, 0, n), now) || Boolean(keepFor(n)), surplus: forSale,
            saleValue: n => Journal.priceOf(life, n, now)?.sell ?? null }) : null;
        // What it took out of the bank to sell (an errand for coins) stays in the bag until it is sold (seen live: a bot withdrew
        // 24 ore to sell, then banked it to make room for combat, and again, and again).
        const selling = Life.sellingNow(life?.selling, now);
        const room = fighting?.do === "fight" && !upgrading ? Fighting.makeRoom({ carried: inv.map(i => i.name).filter(n => !selling.has(String(n).toLowerCase())), rules: policy, keep: [...kitNames, ...Activity.justTaken(session?.transfers)] }) : null;
        const kitStep = fighting?.do === "fight" && !melee && combat?.prep ? { ...combat.prep, preparing: combat.style === "ranged" ? "a ranged kit" : "runes for " + (combat.kit?.spell ?? "magic") } : null;
        return Fighting.readyOrder({ upgrading, room, kitStep, arming, gearing });
    };
    const fightStep = prepFor(fighting) ?? fighting;
    const dressAgain = () => { const own = armingNow(); if (own?.do === "withdraw") return own; dressing = true; try { return prepFor({ do: "fight" }) ?? own; } finally { dressing = false; } };
    // Production by the make menu (Production): an activity with such methods that Gathering does not already feed, or a pinned make method.
    const pinned = chose.methodKey ? Registry.forWorld(world).methods.find(m => m.key === chose.methodKey) : null;
    const executor = Registry.executorFor(pinned, { fed: Boolean(Gathering.feeds(world)[activity]), makes: Production.methodsOf(Registry.forWorld(world), activity).length, interacts: Interaction.methodsOf(Registry.forWorld(world), activity).length, produceCaps: Production.CAPS });
    const producing = !chose.methodBlocked && executor === "produce";
    const interacting = !chose.methodBlocked && executor === "interact";
    // Agility laps (Agility): a pinned course, or Agility chosen as the activity.
    const lapping = !chose.methodBlocked && !producing && !interacting && (pinned?.capability === "agility:lap" || activity === "agility");
    // Hunter traps laid from the bag (Hunter): a pinned trap method, or Hunter chosen as the activity.
    const hunting = !chose.methodBlocked && !producing && !interacting && !lapping && (pinned?.capability === "trap" || activity === "hunter");
    // Farming patches (Farming): a pinned crop, or Farming chosen as the activity; its planted patches are its memory (life.farm).
    const farming = !chose.methodBlocked && !producing && !interacting && !lapping && !hunting && (pinned?.capability === "farm" || activity === "farming");
    // Furniture in its own house (Construction): a pinned piece, or Construction chosen as the activity; its house is its memory (life.house).
    const building = !chose.methodBlocked && !producing && !interacting && !lapping && !hunting && !farming && (pinned?.capability === "build" || activity === "construction");
    const spellbookNow = () => { try { return sdk.spellbook?.(sdk.self()) ?? null; } catch { return null; } };
    let step = chose.methodBlocked ? { do: "idle", why: "method not allowed: " + chose.methodBlocked }
        : lowHealth && !Questing.diesHere(questing) && !((fighting || Fighting.fightsOn(questing)) && hasFood) && !(questing && Life.pennedNow(life, now, here)) ? { do: "flee", why: "health low (" + me.hitpoints + "/" + maxHp + ")" }
        : questing ? questing
        : slayerStep && slayerStep.do !== "fight" ? slayerStep
        : fighting ? fightStep
        : lapping ? Agility.next({ registry: Registry.forWorld(world), courses: world.courses(), startOf: c => world.courseStart(c), pin: chose.method ?? null, level: skillLevel("agility"), here, places, now, policy, persona, attacked, hp: me.hitpoints, maxHp, nearby: (here?.z ?? 0) > 0 ? (sdk.getNearbyLocs?.({ radius: 20 }) ?? []) : [] })
        : farming ? Farming.next({ world, registry: Registry.forWorld(world), pin: chose.method ?? null, level: skillLevel("farming"), poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, policy, farm: life?.farm ?? {} })
        : building ? Construction.next({ world, registry: Registry.forWorld(world), pin: chose.method ?? null, level: skillLevel("construction"), levels: lvAll, poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, policy, house: Construction.knownHouse(life?.house ?? {}, sdk.getVarbit?.(Construction.HOUSE_VARBIT)), gather: gatherFor })
        : hunting ? Hunter.next({ world, registry: Registry.forWorld(world), pin: chose.method ?? null, level: skillLevel("hunter"), poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, policy })
        : interacting ? Interaction.next({ world, registry: Registry.forWorld(world), skill: activity, pin: chose.method ?? null, level: skillLevel(activity), poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, policy, attacked, questDone })
        : producing ? Production.next({ world, registry: Registry.forWorld(world), skill: activity, pin: chose.method ?? null, level: lvAll[activity] ?? skillLevel(activity), free: 28 - inv.length, poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, policy, fight: policy.combat ? fightForItem : null, gather: gatherFor, questDone, taught: Production.taughtOf({ varbitOf: id => sdk.getVarbit?.(id), questDone, diaryDone: (diary, tier) => { try { return sdk.diaryStates({ diary, tier }).some(s => s.complete); } catch { return false; } } }), book: spellbookNow(), levels: lvAll })
        : activity !== "fishing" ? Gathering.next({ world, combat: Fighting.combatLevel(lvAll), skill: Gathering.feeds(world)[activity] ?? activity, pin: chose.method ?? null, focus: Gathering.feeds(world)[activity] ? activity : null, level: skillLevel(Gathering.feeds(world)[activity] ?? activity), levels: { firemaking: skillLevel("Firemaking"), smithing: skillLevel("Smithing"), fletching: skillLevel("Fletching"), runecrafting: skillLevel("Runecrafting") }, free: 28 - inv.length, poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now, full: inv.length >= 28, items: products, policy, attacked, questDone, failed: buyFailed, keep: keepFor, haul: life?.haul ?? null })
        : lifeStep(pinned?.capability === "fish" ? { pin: pinned.method, raw: [...new Set([...raw, ...inv.map(i => i.name).filter(n => pinned.method.outputs?.includes(n))])] } : {});
    // On an Agility course's roofs: the lap is finished first, whatever comes next (the course is the only way down).
    // In a mine only a teleport reaches (rune essence): out by the portal before anything else (Gathering.leaveFirst).
    // Equip for incidental fights first. Check food once the final target is known.
    if (step?.do === "fight" && step !== fightStep && !step.preparing && !lowHealth && !(step.quest && Questing.bankless(life?.questLog?.[step.quest]))) {
        const prep = prepFor(step);
        const errand = step.quest ? { quest: step.quest, questName: step.questName } : {};
        if (prep && !["prepare", "fight"].includes(prep.do)) step = { ...prep, ...errand, why: (prep.why ? prep.why + ", " : "") + "before fighting " + (step.target ?? "") };
    }
    step = Gathering.leaveFirst(world, step, sdk.getNearbyLocs?.({ radius: 32 }) ?? []) ?? step;
    const finish = (here?.z ?? 0) > 0 ? Agility.finishFirst(step, { courses: world.courses(), here, nearby: sdk.getNearbyLocs?.({ radius: 20 }) ?? [], walksTo: l => { const way = sdk.planTravel?.(l.x, l.y, l.z ?? here.z, { teleports: false, reach: 2 }); return way?.result === "planned" && way.legs.every(leg => leg.kind === "walk"); } }) : null;
    if (finish) {
        // Stuck on the course (no obstacle it can reach: saved on a tightrope when the server stopped mid-crossing, seen live:
        // Ghosty, Fresh 4, a bot, Stress 4, LpFight 8299, four misses every cycle): after two tries it casts Home Teleport, as a
        // stranded player does, instead of trying the same obstacle for good.
        if (Places.streak(places, finish.k) >= 2 && !inDeathsOffice(sdk)) step = { do: "home", why: "stuck on the " + finish.area.name + " (no obstacle it can reach): home teleport" };
        else step = finish;
    }
    // The same when agility is what it chose: the course's own resume lap (Agility.next, "carries on along ... from obstacle N") failed
    // twice from here (seen live: Tamsin, "I can't reach that!" mid clothes line on Varrock's roofs, every cycle for an hour).
    else if (step?.do === "lap" && step.resumeAt != null && (here?.z ?? 0) > 0 && Places.streak(places, step.k) >= 2 && !inDeathsOffice(sdk))
        step = { do: "home", why: "stuck on the " + (step.area?.name ?? "course") + " (no obstacle it can reach): home teleport" };
    const errand = step;
    const casts = name => Boolean(sdk.canCast?.(sdk.self(), name));
    // Stranded (no shop or bank it can reach from here, lately): Lumbridge Home Teleport, the free spell every player has.
    // Only far from Lumbridge, where the spell lands: at home a missing keeper is a missing keeper, not a lost character.
    const awayFromHome = Life.away(here, step) || Life.nothingBelow(step, here, Questing.errandFails(life?.questLog, step));
    // Also stranded on an upper floor, near home or not (seen live: a bot upstairs in a Draynor house, 120 tiles from Lumbridge,
    // failed "no bank known nearby" 76 times).
    if (Life.strandedNow(life, now, here) && (awayFromHome || (here.z ?? 0) > 0) && !lowHealth && !inDeathsOffice(sdk) && !Questing.playsHere(step)) step = { do: "home", why: "no shop or bank it can reach from here", ...(step.quest ? { quest: step.quest, questName: step.questName } : {}) };
    // Every way out of here too dangerous for it (Life.hemmedAfter): from home it goes about its errands.
    if (Life.hemmedNow(life, step, here, now) && awayFromHome && !attacked && !lowHealth && !inDeathsOffice(sdk)) step = { do: "home", why: "every way out of here is too dangerous for it: home, and on from there" };
    if (step?.quest && Questing.seeksOut(step, here, life?.questLog?.[step.quest]) && !attacked && !lowHealth && !inDeathsOffice(sdk)) step = Questing.wayOut(step, life?.questLog?.[step.quest]) ?? step;
    if (step?.do === "home") step = Questing.overWall(step, { errand, here, locs: sdk.getNearbyLocs?.({ radius: 10 }) ?? [], refused: l => Places.streak(places, Places.key("exit", l.x, l.y)) > 0 });
    // The fare or pass a quest's way asked for, out of the bank first (not where no bank is in reach).
    if (!attacked && !Life.strandedNow(life, now, here) && policy.bank !== false) {
        const purse = { carried: n => inv.filter(i => i.name === n).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0), banked: n => n === "Coins" ? poss.coins.banked ?? 0 : poss.holds?.(n)?.banked ?? 0 };
        // Not out of a quest's own copy of a place, nor under the map: it has what it came with.
        const banks = here.x < Questing.INSTANCE_X && here.y < 9000;
        const entry = step.quest ? life?.questLog?.[step.quest] : null;
        if (entry?.fare) step = { ...step, fare: entry.fare };
        step = Questing.fareStep(step, life, purse) ?? (banks ? Questing.coinStep(step, { ...purse, free: 28 - inv.length }, entry) ?? Questing.disarmStep(step, { worn: (sdk.getEquipment?.() ?? []).filter(i => i?.id > 0), bag: inv, free: 28 - inv.length, log: entry }) : null) ?? step;
    }
    // Home Teleport still cooling down (the game said how long): it waits a minute and looks again, as a player does, instead of
    // casting into the same refusal every cycle (Life.homeCooldownAfter).
    step = Life.homeOrWait(step, life?.homeCooldown, now, casts);
    // A quest errand where monsters of its level or above live (the Cauldron of Thunder's skeletons in Taverley Dungeon): food in the bag
    // first, as before a fight, taken from the bank or fished and cooked (seen live: a bot, combat 13, went down with four
    // meats and no food, and a Skeleton killed it at the cauldron). The map tells a player what lives there, as the wiki does.
    if ((step.do === "use-on-loc" || step.do === "talk") && step.at && policy.combat !== false) {
        const strong = (() => { try { return world.monstersNear?.(step.at, Fighting.combatLevel(lvAll)) ?? []; } catch { return []; } })();
        const food = strong.length ? Fighting.supply({ carried: inv.map(i => i.name), noted: inv.filter(i => Food.isFood(i.name) && !edible(i)).map(i => i.name), step, banked: n => poss.holds?.(n)?.banked ?? 0, persona, rules: policy }) : null;
        if (food) step = food.do === "prepare" ? { ...lifeStep({ forFood: true, foodWant: Fighting.foodWanted(persona, step) }), preparing: "food for " + (step.questName ?? "an errand") } : { ...food, preparing: "food for " + (step.questName ?? "an errand") };
    }
    // A quest NPC who hands something over needs room for it: put away what it carries first, never the quest's own items or tools.
    const handout = Inventory.handouts(inv.map(i => i.name), n => world.item?.(inv.find(i => i.name === n)?.id), step.quest && !life?.questLog?.[step.quest] ? { [step.quest]: {} } : life?.questLog);
    if (helperItems) { helperItems.fails = Questing.failsAt(life?.questLog, step); helperItems.made = Questing.madeItems(life?.questLog); helperItems.noRoom = Questing.toldNoRoom(sdk.getChat?.({ limit: 8 }) ?? [], session.roomTold ?? 0) || Questing.saidNoRoom(life?.questLog, step); }
    const intended = step;
    const gift = Questing.roomForGift(step, inv.map(i => i.name), policy, Fighting.makeRoom, { ...helperItems, handout, here, bankless: Questing.bankless(life?.questLog?.[step.quest]), arms: wielded && !noShot ? null : inv.find(i => meleeDef(i.name))?.name });
    const onTheWay = Life.wayKept(life, now);
    // What its bag may part with on `step` (Inventory.guard).
    const bagRules = step => ({ handout, questItems: new Map([...Inventory.questItems(Questing.QUESTS, (k, q) => (Boolean(life?.questsStarted?.[q.key]) || chose?.key === q.key || step.questName === q.name) && !questDone(q.name)), ...Questing.madeItems(life?.questLog), ...(helperItems?.all ?? []), ...onTheWay, ...Questing.sipsKept(step, inv)]), yielding: helperItems?.step ? new Map([...helperItems.step, ...onTheWay, ...Questing.sipsKept(step, inv)]) : null, made: helperItems?.made, price: n => { const id = inv.find(i => i.name === n)?.id; return id != null ? rememberedPrice(id) ?? null : null; },
        cooking: step.do === "cook", tools: step.tools ?? [], using: step.using ?? (step.do === "fight" ? (step.questNeeds?.length ? undefined : step.tools ?? []) : ["fish", "gather"].includes(step.do) && Array.isArray(step.tools) ? step.tools : undefined), count: n => inv.filter(i => i.name === n).reduce((a, i) => a + (i.amount ?? i.count ?? 1), 0) });
    if (gift?.do === "drop") session.roomTold = lastSerial(sdk);
    if (gift) step = gift;
    // A lamp or book of experience it carries (a quest's, a diary's, a random event's): used now, as a player does, the experience put
    // toward its plan's skill, else a slow one its build trains (Rewards; owner, 2026-12-20: "make sure bots use any lamps or quest
    // rewards too"). Not while attacked, fighting or on a course; a reward the game refused lately waits (Places "reward").
    if (!attacked && !lowHealth && typeof actions.chooseXpReward === "function" && !["fight", "flee", "lap", "home"].includes(step.do)) {
        const rub = (() => { try { return Rewards.next({ inventory: inv, levels: lvAll, goal: planned?.step?.skill ?? activity,
            trains: (s, l) => policy.trains?.(s, l) !== false, skip: n => Places.avoid(places, Places.key("reward", 0, 0, String(n).toLowerCase()), now) }); } catch { return null; } })();
        if (rub) step = rub;
    }
    // Coin pouches carried outside a pickpocketing trip are opened (the trip opens its own as they pile up).
    if (!attacked && !lowHealth && step.do !== "interact" && !["fight", "flee", "lap"].includes(step.do) && Rewards.openPouches({ inventory: inv, persona }))
        step = { do: "open-pouches", why: "opens its coin pouches" };
    // A shop price it could not pay last time (the open shop showed it): until it holds that much, earn first rather than walk back.
    let short = step.do === "buy" && step.via === "shop" ? life?.unaffordable?.[String(step.item).toLowerCase()] : null;
    // Nor does it set off for what all its coins together cannot pay for (Supplies.leastCost): it earns first.
    const least = step.do === "buy" && step.via === "shop" ? buyLeast(step) : 0;
    if (least && cannotPay({ carried: poss.coins.carried ?? 0, banked: poss.coins.banked, least, banks: policy.bank !== false }))
        step = { do: "idle", why: "no way found to obtain " + step.item + " (cannot afford " + least + " yet)", item: step.item }, short = { price: least, at: now };
    else if (short && now - short.at < 30 * 60000 && (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) < short.price)
        step = { do: "idle", why: "no way found to obtain " + step.item + " (cannot afford " + short.price + " yet)", item: step.item };
    if (!short && step.cost) short = { price: step.cost, at: now };
    // A tool it cannot get (no coins, no free spawn): earn the coins (sell surplus, fish, cut, mine or fight chickens), then come back to it. A fisherman without a net too.
    // Only when coins are what it lacks: a price it could not pay, or under 100 coins in all. Rich, the item is out of reach some other way
    // (seen live: Mid 4, 152,094 coins banked, could not reach a pickaxe seller and sold 83 onions on the Exchange 52 times "needing 1 coin").
    const broke = (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) < (short?.price ?? 100);
    if (step.do === "idle" && /no way found to (obtain|get)/.test(step.why ?? "") && !lowHealth && broke) {
        // The ways it may earn, in its own order (Choices.earnWays: account rules first, then taste). Surplus never includes what its own
        // activity needs now (ore for Smithing, logs with a tinderbox or knife); it is sold first to the shops that stock it.
        const unsellable = n => Places.avoid(places, Places.key("sell", 0, 0, n), now);
        let earn = null;
        const tried = [];
        // Its stock first (Selling): what it carries and banked that the Exchange buys, sold in one trip, before it works for coins.
        const shortBy = short?.price ? Math.max(1, short.price - (poss.coins.carried ?? 0) - (poss.coins.banked ?? 0)) : 1;
        const stockSale = sellingTrip({ needCoins: shortBy });
        if (stockSale) { earn = stockSale; tried.push("stock"); }
        for (const { way } of earn ? [] : Choices.earnWays({ rules: policy, persona })) {
            tried.push(way);
            if (way === "surplus") {
                earn = Fighting.earnFrom({ carried: inv.map(i => i.name), banked: [...(poss.banked?.entries?.() ?? [])].filter(([, c]) => c > 0).map(([n]) => n), activity, bank: policy.bank, unsellable: n => unsellable(n) || Boolean(keepFor(n)), surplus: forSale });
                if (earn?.do === "sell") earn = { ...earn, keepers: [...new Set(earn.items.flatMap(n => { const id = inv.find(i => i.name === n)?.id; const p = id != null ? economy?.acquire?.plan?.(id, n, { coins: 1e9, persona, owned: false }) : null;
                    return p ? [p.route, ...(p.alternatives ?? [])].filter(r => r?.via === "shop" && policy.routes(r)).flatMap(r => r.keepers ?? []) : []; }))] };
            } else if (way === "fishing") earn = activity === "fishing" ? null : lifeStep({ forCoins: true });
            else if (way === "produce") {
                // Where onions grow: the map read (sdk.objectSites) first; it throws on a dev server (SDK row 7), then the Wiki's fields.
                let sites = null;
                try { const s = sdk.objectSites?.({ name: /^onion$/i, near: here, radius: 400, limit: 30 }); sites = s?.length ? { Onion: s } : null; } catch { sites = null; }
                earn = Gathering.produceStep({ here, places, now, sites });
            } else if (way === "chickens") earn = Fighting.next({ levels: lv, rules: policy, persona, carried: inv.map(i => i.name), wielded, full: inv.length >= 28, items: loot, area: name => monsterArea(name, undefined, true), farArea: name => monsterArea(name, Infinity, true), places, now, monsters: life?.monsters ?? {}, only: "Chicken" });
            else earn = Gathering.next({ world, combat: Fighting.combatLevel(lvAll), skill: way, forCoins: true, level: skillLevel(way), poss, persona, acquire, obtain: knowledge?.route.obtain, here, places, now,
                full: inv.length >= 28, items: products, policy, attacked, free: 28 - inv.length });
            if (earn && earn.do !== "idle") break;
        }
        // A full bag cannot take loot: put away what it carries first (raw fish too, it is not cooking now), or each fight step
        // kills one monster, leaves the drop and starts again (live: a bot, 28 slots of shrimps, 23 one-kill steps in a row).
        if (earn?.do === "fight") { const room = Fighting.makeRoom({ carried: inv.map(i => i.name), rules: policy, keepRaw: false, keep: Activity.justTaken(session?.transfers) }); if (room) earn = room; }
        if (earn && earn.do !== "idle") earn = { ...earn, earning: tried.at(-1) };
        if (earn && earn.do !== "idle") step = { ...earn, preparing: "coins for " + String(step.why).replace(/^no way found to (obtain|get) (an? )?/, "") };
    }
    // Selling (Selling): its stock builds up over activities, bag and bank together, and goes in one trip that fills the Exchange's
    // slots. A haul that would be sold alone joins the stock instead, until the stock is worth its batch; a new activity starts with a
    // selling trip when the stock is worth it (owner, 2026-12-20: "a normal player could do 2-3 activities, then sell").
    if (step.do === "ge-sell" && step.haul && life?.haul?.phase !== "selling" && !step.stockTrip) {
        const sale = sellingTrip({ between: true, first: step.items });
        step = sale ? { ...sale, haul: step.haul } : { do: "haul-done", outcome: "stock", haul: step.haul, why: String(step.why ?? "").replace(/: sells them on the Grand Exchange$/, "") + ": banked for a selling trip (" + Selling.style(persona).name + ")" };
    } else if (auto && !kept && !lowHealth && !attacked && !["flee", "home", "ge-sell", "leave"].includes(step.do) && !inDeathsOffice(sdk)) {
        const sale = sellingTrip({ between: true });
        if (sale) step = { ...sale, preparing: "a selling trip before " + (chose?.activity ?? "the next activity") };
        // What is not worth an Exchange slot goes to a shop (a general store buys anything), keeping one of each (owner, 2026-12-20: "under
        // sell minimum to general store, if we already have 1 of the item"; a bot carried 9 smithed bronze axes). Selling.junk.
        else if (policy.bank !== false || policy.exchange !== false) { try {
            const counts = new Map();
            for (const i of inv) counts.set(i.name, (counts.get(i.name) ?? 0) + (i.amount ?? i.count ?? 1));
            // A tool keeps one in the bag whatever the bank holds: the one it works with (seen live: a bot tried to sell its only carried
            // Bronze pickaxe because one was banked; the tool guard refused and it idled 70 times).
            const TOOL = /(axe|pickaxe|hammer|chisel|knife|tinderbox|net|rod|harpoon|pot|shears|needle|bucket|pestle and mortar)$/i;
            const junk = Selling.junk({ carried: [...counts].map(([name, carried]) => ({ name, carried, banked: TOOL.test(name) ? 0 : poss.holds?.(name)?.banked ?? 0 })), bagUsed: inv.length,
                // A smithed axe or pickaxe it keeps one of (Selling.junk keeps one), not all of: kept tools are spares past the first.
                keep: n => (Boolean(keepFor(n)) && !/ (axe|pickaxe)$/i.test(n)) || Fighting.FOOD.test(n) || Fighting.RAW_FOOD?.test?.(n) || Places.avoid(places, Places.key("sell", 0, 0, n), now)
                    || Inventory.unsellable(n, bagRules(step)), // refused below, the sale would take the place of whatever it was about to do
                worth: n => { const id = world.itemId(n); return guidePrice(id) ?? world.item(id)?.value ?? null; },
                min: Selling.minWorth({ coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) }) });
            if (junk) step = { do: "sell", items: junk.items, amounts: junk.amounts, keepers: [], preparing: "a general store trip before " + (chose?.activity ?? "the next activity"), why: junk.why };
        } catch {} }
    }
    // After a death: leave the office first, then fetch what the gravestone holds where it died (graves last about 15 minutes).
    // Near the end of its time, put away what it carries rather than stop halfway (Agenda.wrapUp).
    // The inventory ruleset (Inventory.LivingPlayer.js): every item has a class; quest items, tools and worn gear are never thrown
    // away, valuables never dropped. A gathering trip starts with a bag cleared of what it does not need (a full load: 27 caught), as a
    // player looks at the bag before walking to the trees. Live 2026-12-17: bud started woodcutting with a fuller bag after a quest.
    // A diary task it was asked to do (the `diary` parameter: a DIARY_TASKS key), played by the same capabilities; the place counts.
    const diaryRow = diaryShort ? null : diaryPinned;
    if (diaryRow && !lowHealth) {
        const tools = [...inv, ...(sdk.getEquipment?.() ?? [])].map(i => String(i?.name ?? "").toLowerCase());
        step = Objectives.diaryStep(diaryRow, { world, here, nearby: (here?.z ?? 0) > 0 ? (sdk.getNearbyLocs?.({ radius: 20 }) ?? []) : [], levels: lv, has, hasTool: n => tools.includes(n.toLowerCase()), chopped: Boolean(life?.diaryChopped?.[diaryRow.key]), phase: life?.diaryPhase?.[diaryRow.key] ?? null,
            shopKeepers: name => [...new Set((world.shops({ name }) ?? []).flatMap(sh => (sh.keepers ?? []).map(k => typeof k === "string" ? k : k.name)).filter(Boolean))],
            getItem: name => Life.shopFirst(Life.toolStep({ tool: name, id: world.itemId?.(name), forMethod: "diary", poss, rules: Life.routesLeft(policy, name, buyFailed), acquire, persona, obtain: knowledge?.route.obtain, places, now, here }), () => (buyFailed(name) ? null : Gathering.shopFor({ world, poss, name, forMethod: "diary" })), acquire?.tooFar) });
    }
    // The final choice may be a Slayer task, a gear hunt, a quest click or a spell.
    const beats = attacked && Danger.respond({ attacker: attackers[0], level: Fighting.combatLevel(lvAll), hp: (me.hitpoints ?? maxHp) / maxHp, rules: policy, persona }) === "fight";
    step = Questing.huntStep(life?.questLog, Questing.turnOn(step, { attacker: attackers[0] ?? null, beats, here, log: life?.questLog }));
    step = Questing.onCue(step, { chat: World.gameSays(sdk, 40), inv, here, tick: sdk.tick?.() ?? 0 });
    if (step?.quest && /^Travel to your POH\b/i.test(step.why ?? "")) step = Construction.visitFor({ step, here, portal: Construction.portalFor(world, Construction.knownHouse(life?.house ?? {}, sdk.getVarbit?.(Construction.HOUSE_VARBIT)), here) });
    step = Questing.lostBoat(step, { entry: attacked ? null : life?.questLog?.[step.quest], ports: OWN_BOATS.filter(id => (sdk.getVarbit?.(id) ?? 0) > 0).map(id => sdk.getVarbit(id + BOAT_PORT)), here: onMap(sdk, here), wrights: () => World.clusters(sdk, "options", ["recover-boat"], here) });
    step = Questing.landNow(step, Questing.failsAt(life?.questLog, step));
    if (/^qh-(?:loc|npc)$/.test(step.do ?? "") && step.quest) {
        const tries = Questing.triesOf(life, step.quest);
        step = Questing.toMyBoat(step, { here, log: life?.questLog, first: sdk.sailingDock?.() ?? null, planks: at => world.sites("Gangplank", at) ?? [] });
        step = Questing.byBoat(step, { last: life?.questLog?.[step.quest]?.last ?? null, owns: OWN_BOATS.some(id => (sdk.getVarbit?.(id) ?? 0) > 0), here: onMap(sdk, here), moorings: at => ["Mooring point", "Gangplank"].flatMap(n => world.sites(n, at, 8) ?? []) });
        step = Questing.otherPlace(step, { tries, npcs: sdk.getNearbyNpcs?.({ radius: 20 }) ?? [] });
        step = Questing.askRound(Questing.toThem(step, { npcs: sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], tries, last: life?.questLog?.[step.quest]?.last ?? null }), { tries, where: name => world.npcsNamed([name], step.at ?? here)?.[0] ?? null, asked: life?.questLog?.[step.quest]?.asked ?? [] });
    }
    if (step.do === "qh-take" && step.quest) step = Questing.toShelf(step, { chat: sdk.getChat?.({ limit: 100 }) ?? [], tries: Questing.triesOf(life, step.quest), where: name => (sdk.getNearbyNpcs?.({ radius: 20 }) ?? []).find(n => n.name === name) ?? world.npcsNamed([name], here)?.[0] ?? null,
        sites: near => world.sites("Bookshelf", near, 1000, { anyFloor: true }) ?? [] });
    step = Questing.guardsFirst(step, { npcs: sdk.getNearbyNpcs?.({ radius: 15 }) ?? [] });
    step = Questing.toDrop(step, { ground: sdk.getGroundItems?.({ radius: 15 }) ?? [] });
    step = Fighting.rearm(step, { log: life?.questLog?.[step.quest], now, wielded: noShot ? null : wielded, worn: sdk.getEquipment?.() ?? [], barred: attacked || Questing.ownBattle(step) || World.offSurface(here) || (here?.x ?? 0) >= Questing.INSTANCE_X || Life.strandedNow(life, now, here), gear: dressAgain });
    step = Fighting.armAhead(step, { wielded, arm: armingNow, barred: attacked || Questing.ownBattle(step) || World.offSurface(here) || (here?.x ?? 0) >= Questing.INSTANCE_X || Life.strandedNow(life, now, here), spent: noShot });
    step = Fighting.provision(step, { beats, here, below: World.offSurface(here), hurt: (me.hitpoints ?? maxHp) / maxHp < 0.5, copied: Questing.ownBattle(step) || (here?.x ?? 0) >= Questing.INSTANCE_X, owed: life?.foodOwed ?? null, inventory: inv, itemId: world.itemId, persona, rules: policy, attacked, stranded: Life.strandedNow(life, now, here),
        owing: Life.tripWant(life?.travelItems, step, inv, buyFailed) ? 1 : 0,
        easy: (step.level ?? Infinity) * 4 <= Fighting.combatLevel(lvAll),
        banked: n => poss.holds?.(n)?.banked ?? 0,
        acquire: want => {
            const buy = policy.bank !== false && policy.routes({ via: "ge" }) && Fighting.foodToBuy({
                coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) - reserve({ persona }).coins,
                want: want * 2, guide: n => buyFailed(n) ? null : guidePrice(world.itemId(n)) });
            return buy ? { do: "buy", via: "ge", implemented: true, ...buy, forMethod: "combat", why: "buys food for combat" }
                : lifeStep({ forFood: true, foodWant: want });
        } });
    step = Questing.prayAhead(step, { here, points: me.prayerPoints ?? 0, level: lvAll.prayer ?? 1, fight: Food.plannedCombat(step) && (step.level ?? Infinity) * 4 > Fighting.combatLevel(lvAll), trail: life?.questLog?.[step.quest]?.trail ?? [],
        barred: attacked || Questing.ownBattle(step) || World.offSurface(here) || (here?.x ?? 0) >= Questing.INSTANCE_X || Life.strandedNow(life, now, here), sites: () => sdk.objectSites?.({ id: Questing.ALTARS, near: here }) });
    step = Questing.sipsAhead(step, { level: lvAll.prayer ?? 1, inventory: inv, banked: n => poss.holds?.(n)?.banked ?? 0, coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0),
        price: policy.bank !== false && policy.routes({ via: "ge" }) && !buyFailed("Prayer potion(4)") ? guidePrice(world.itemId("Prayer potion(4)")) : null,
        barred: attacked || Questing.ownBattle(step) || World.offSurface(here) || (here?.x ?? 0) >= Questing.INSTANCE_X || Life.strandedNow(life, now, here) });
    const invRules = bagRules(step);
    // A fight for an item it needs (a quest's meat, a herb): room for that drop first, or the drop stays on the ground (seen live:
    // a bot, a bag of raw fish, killed cow after cow and left each Raw beef: "no room").
    if (step.do === "fight" && step.questNeeds?.length && inv.length >= 28) {
        const ready = Inventory.readyFor("loot", { carried: inv.map(i => i.name), room: step.questNeeds.length, bank: policy.bank !== false, ...invRules });
        if (ready) step = { ...ready, quest: step.quest, questName: step.questName, preparing: "room for " + step.questNeeds.join(", ") };
    }
    // A quest errand that collects (shear wool, pick grain): room for what it collects, or it never clicks once (seen live:
    // a bot, a full bag, "sheared 0 wool" in 0 ms, cycle after cycle).
    if (step.quest && step.do !== "fight" && step.products?.length && 28 - inv.length < Math.min(step.want ?? 1, 27)) {
        const ready = Inventory.readyFor("errand", { carried: inv.map(i => i.name), room: Math.min(step.want ?? 1, 27), bank: policy.bank !== false, ...invRules });
        if (ready) step = { ...ready, quest: step.quest, questName: step.questName, preparing: "room for " + step.products.join(", ") };
    }
    // Getting food (for a fight or a dangerous errand) with a full bag: what it banks is everything but the food, quest items and tools,
    // never the food it is getting (seen live: a bot, a bag of logs, withdrew 2 fish, banked those 2 as "a full load", again).
    // Only a step that needs room (a catch or a load to come) or that would bank the food: a cook or a withdraw goes on as it is (live
    // 2026-12-18: a bot, a bag of raw fish to cook, banked one Clue geode four times instead, and gave up on questing).
    step = Inventory.gettingFood(step, { carried: inv.map(i => i.name), bank: policy.bank !== false, ...invRules });
    // About what a purchase takes out of its coins (Supplies.purchaseCost), 0 when it needs none from the bank.
    const buyCost = s => { const id = world.itemId(s.item); return purchaseCost(s, { guide: buyGuide(id), value: world.shopValue(id), shown: life?.unaffordable?.[String(s.item).toLowerCase()]?.price, persona, banks: policy.bank !== false }); };
    // An item its trips need (life.travelItems: a Shantay pass, waterskins): bought before it goes back, as a player buys the pass
    // at Shantay's (seen live: bots walked to the gate with coins, were turned back, and gave the desert mines up).
    if (!attacked) {
        const want = here.x < Questing.INSTANCE_X ? Life.tripWant(life?.travelItems, step, inv, buyFailed) : null;
        const trip = Life.tripStep(want, { carried: inv.map(i => i.name), banked: n => (policy.bank !== false ? poss.holds?.(n)?.banked ?? 0 : 0), buy: () => Life.shopFirst(Life.toolStep({ tool: want.name, id: world.itemId?.(want.name), amount: want.amount, forMethod: "travel", poss, rules: policy, acquire, persona, obtain: knowledge?.route.obtain, places, now, here }), () => Gathering.shopFor({ world, poss, name: want.name, forMethod: "travel" }), acquire?.tooFar) });
        // Its quest's, like any errand on the way: with its coins banked before the drop it took them out again, and went round (seen live).
        if (trip) step = Questing.forQuest(trip, step);
    }
    // Stock teleport runes on the GE when Magic >= 25, allowed on the GE, and spare coins cover it without starving gear/food.
    if (["gather", "fish", "fight", "walk", "idle"].includes(step.do) && !step.preparing && !attacked && policy.exchange !== false && inv.length <= 24) {
        const tpBuy = teleportSupply({
            magic: skillLevel("magic"),
            poss,
            rules: policy,
            persona,
            spendable: poss.coins.spendable,
            worn: observation.equipment ?? [],
            guidePrice: name => guidePrice(world.itemId?.(name)),
            buyFailed,
        });
        if (tpBuy) step = tpBuy;
    }
    // A fight after another activity: the logs or ore it left in the bag go to the bank first, as a player banks before a trip
    // (owner, 2026-12-20: "goes back to combat with an inv full of logs"). Not when attacked: it fights back where it stands.
    if (step.do === "fight" && !step.preparing && !step.questNeeds?.length && !attacked && policy.bank !== false) {
        const ready = Inventory.readyFor("fight", { carried: inv.map(i => i.name), lootRoom: 6, bank: true, ...invRules, keep: kitNames });
        if (ready) step = Questing.forQuest(ready, step);
    }
    if (["fish", "gather"].includes(step.do) && !step.preparing) {
        const ready = Inventory.readyFor("gather", { carried: inv.map(i => i.name).filter(n => !(step.products ?? []).includes(n) && n !== step.item), bank: policy.bank !== false, ...invRules });
        if (ready) step = ready;
    }
    // A buy needs a free slot: with a full bag, put away what it may first (seen live: a bot, 28 logs and no tinderbox,
    // walked to four general stores in turn and each refused "Not enough space in your inventory").
    // And one for its coins when they are still in the bank (Supplies.buySlots). The coins it already took out stay in the bag while it makes
    // room (`cashKeep`): banked with the rest, it took them out again, had no room again, and went round.
    if (step.do === "buy" && !inv.some(i => i.name === step.item)) {
        const cost = buyCost(step), room = buySlots({ cost, carried: coinsHeld(sdk), banked: poss.coins.banked, persona });
        const ready = 28 - inv.length < room ? Inventory.readyFor("buy", { carried: inv.map(i => i.name), room, bank: policy.bank !== false, ...invRules }) : null;
        if (ready) step = { ...Questing.forQuest(ready, step), cashKeep: cost, why: ready.why + " to buy " + step.item };
    }
    if (step.do === "withdraw" && step.clear && kitNames.length) step = { ...step, keeps: kitNames };
    // The same before taking items out of the bank: a full bag takes nothing (seen live: a bot, "Could not withdraw Tinderbox
    // (inventory full?)" five times in a row). Coins stack onto coins it carries, so they need no room.
    const withdrawing = step.do === "withdraw" ? (step.items ?? []).filter(n => !/^coins$/i.test(n) || !inv.some(i => /^coins$/i.test(i.name))) : [];
    if (withdrawing.length && inv.length >= 28) {
        const ready = Inventory.roomToTake({ carried: inv.map(i => i.name), room: withdrawing.length, bank: policy.bank !== false, ...invRules, keep: Activity.justTaken(session?.transfers) });
        if (ready) step = { ...Questing.forQuest(ready, step), why: ready.why + " to take out " + withdrawing.join(", ") };
    }
    const wrap = ["fish", "gather", "fetch", "buy", "idle"].includes(step.do) ? Agenda.wrapUp({ left: session.left ?? 99, items: [...raw, ...cooked, ...products], policy }) : null;
    // Only what it may put away: an end-of-session bank of quest items alone (Doric's clay and copper) is no step, and the step it
    // would have replaced goes on (seen live: a bot idled every short session on "nothing it may bank (Clay, Copper ore)").
    const wrapSafe = wrap ? Inventory.guard(wrap, invRules) : null;
    if (wrapSafe) step = wrapSafe;
    const outOfHouse = Construction.outFirst({ here, step, locs: (here?.x ?? 0) >= Questing.INSTANCE_X ? sdk.getNearbyLocs?.({ radius: 64 }) ?? [] : [] });
    const own = Questing.playable([intended, questing]), template = (x, y, z) => sdk.getTemplateTile?.(x, y, z) ?? null;
    if (inDeathsOffice(sdk)) step = Danger.deathStep(life);
    else if (outOfHouse) step = outOfHouse;
    // Put in an instance copy (x 6400 and beyond) that is not Death's office: a cutscene (the crypt at the end of Romeo & Juliet) is
    // watched; a quest that plays there is played; one gone silent is left by its exit or Home Teleport (Questing.inInstance).
    // Its own house is an instance too: a construct step (Construction.next) builds there or leaves by its portal.
    else if ((here?.x ?? 0) >= Questing.INSTANCE_X && step.do !== "construct") step = Questing.inInstance({ here, step: Questing.inCopy(step, { here, template,
        locs: /^qh-(?:loc|use)$/.test(step.do) && step.ids?.length ? (sdk.getNearbyLocs?.({ radius: 20 }) ?? []).filter(l => Helper.showsAs(l, step.ids)) : [],
        seen: Boolean(step.ids?.length) && [...(sdk.getNearbyNpcs?.({ radius: 20 }) ?? []), ...(sdk.getNearbyLocs?.({ radius: 20 }) ?? [])].some(e => Helper.showsAs(e, step.ids)) }), dialog: sdk.getDialog?.() ?? null, screen: Questing.pipesOpen(sdk, step.why) || Questing.arrowLed(sdk, step.why) || Questing.tilesOpen(sdk) || Dream.dreaming(sdk, step) || Questing.golemOpen(sdk, step.why), quiet: Questing.sceneQuiet(life?.sceneQuiet, now), planned: own && Questing.inCopy(own, { here, template }), cooling: (life?.homeCooldown ?? 0) > now,
        npcs: sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], locs: sdk.getNearbyLocs?.({ radius: 20 }) ?? [], ground: sdk.getGroundItems?.({ radius: 20 }) ?? [] });
    // A copy with nobody left in it (known for one only now): out, and in again.
    if (step.quest && step.copy && !attacked && !lowHealth && Questing.seeksOut(step, here, life?.questLog?.[step.quest])) step = Questing.wayOut(step, life?.questLog?.[step.quest], sdk.getNearbyLocs?.({ radius: 30 }) ?? []) ?? step;
    step = Life.homeOrWait(step, life?.homeCooldown, now, casts);
    // No step banks, drops or sells what its class forbids (a quest item mid-quest, a tool, a valuable on the floor).
    // Whatever planned it, a sale never takes its best gear (Gear.keepSet): those items leave the step, and a step left with none is not taken.
    if (["sell", "ge-sell"].includes(step.do) && (step.items ?? []).some(n => bestGear.has(String(n).toLowerCase()))) {
        const items = step.items.filter(n => !bestGear.has(String(n).toLowerCase()));
        step = items.length ? { ...step, items } : { do: "idle", why: "would not sell its best gear (" + step.items.join(", ").slice(0, 60) + ")" };
    }
    if (["bank", "drop", "sell"].includes(step.do)) { const safe = Inventory.guard(step, { ...invRules, questItems: Inventory.itemsFor(step, invRules) }); step = safe ?? Questing.orItself({ refused: step, planned: intended, carried: inv.map(i => i.name) }); }
    // Its grave first, whatever it had planned (Danger.graveFirst). Not back to one where something far stronger killed it: a player of combat 5 lets those items go rather than die again (live
    // 2026-12-18: a bot went back into Taverley Dungeon for its grave, a level-27 Suit of armour killed it again, the grave was lost).
    step = Questing.owedFirst(step, life?.owed);
    step = Danger.graveFirst(step, Danger.graveInView(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], life?.grave, now), { now, level: Fighting.combatLevel(lvAll), instance: (here?.x ?? 0) >= Questing.INSTANCE_X, free: 28 - inv.length });
    // A fight that closed in around it is left before anything else is done elsewhere.
    if (!inDeathsOffice(sdk)) step = await Questing.sealedExit(step, { here, locs: sdk.getNearbyLocs?.({ radius: 30 }) ?? [], plan, refused: l => Places.avoid(places, Places.key("exit", l.x, l.y), now) });
    // Resolve prerequisites and safety above first. Re-plan only before any click, excluding
    // each dead end once. Reconsider the priority from fresh observations on the next step.
    // The same in plain auto (simulator baseline: a missing combat target left 26 of 100 openings idle): a choice that cannot start
    // is set aside for this decision and the character reconsiders, before any walk or click. A planned step that cannot start is
    // deferred in the note, so the next decision tries another way toward the same ambitions.
    // A shop buy only where a keeper can be reached (byRoute: the travel planner, with what it carries, as the buy itself checks): an
    // item none of whose keepers it can reach is set aside for this decision (buyFailed) and it decides again, before any walk, rather
    // than walk off to fail "no keeper it can reach" (seen live: Mid 4 and 8, Mining 45-48, chose a rune pickaxe, sold in the
    // Dwarven Mine, Keldagrim and the Mining Guild; Fresh 4 a bronze longsword). Remembered for 30 minutes (unaffordable, unreachable).
    // Chosen again by a way that does not ask buyFailed (a fishing net, a quest item): it cannot start; the activity is set aside below.
    if (step.do === "buy" && step.via === "shop" && (session.unreachable ?? []).includes(step.item)) step = { do: "idle", why: "no keeper it can reach sells " + step.item };
    if (step.do === "buy" && step.via === "shop" && step.keepers?.length && (session.unreachable ?? []).length < 6) {
        const access = {};
        const shops = nearestKeepers(sdk, step.keepers, here, places, now, step.item, policy.wilderness, undefined, access);
        const reach = await byRoute(plan, shops.map(e => ({ ...e, x: e.at.x, y: e.at.y, z: e.at.z })), coinsHeld(sdk));
        if (!reach.length) {
            const unreachable = [...(session.unreachable ?? []), step.item];
            const next = await live(ctx, observation, persona, life, account, { ...session, unreachable });
            // `unreachableItems` (`unreachable` is a fight target's), and each step set aside as it was chosen: what TSPS called best, the order tried.
            next.unreachableItems = [...new Set([...(access.denied ? [] : unreachableToRemember([], step.item, reach)), ...(Array.isArray(next.unreachableItems) ? next.unreachableItems : [])])];
            next.setAside = [{ item: step.item, forMethod: step.forMethod ?? null, best: step.best, tried: step.tried }, ...(next.setAside ?? [])].slice(0, 6);
            return next;
        }
    }
    if (!attacked && policy.bank !== false) step = Life.withFare(step, life?.fares, { here, carried: coinsHeld(sdk), banked: poss.coins.banked, now });
    // Cash (the owner's rule, 2026-12-19: bank cash stacks; carry them only when it thinks it needs them): a buy takes its coins out of
    // the bank first (the price estimated from the item's value, or the Exchange quote, with its float on top); a stack it does not
    // mean to spend goes to the bank (Supplies.cashErrand), and is put away whenever it is at a bank anyway (bank and withdraw steps).
    if (step.do === "buy" && (step.via === "shop" || (step.via === "ge" && step.implemented)) && policy.bank !== false) {
        const take = cashFor({ carried: coinsHeld(sdk), banked: poss.coins.banked, need: buyCost(step), least: buyLeast(step), persona });
        if (take > 0) step = { do: "withdraw", from: "bank", items: ["Coins"], amounts: { Coins: take }, forMethod: step.forMethod ?? null, preparing: step.preparing ?? null, why: "takes " + take + " coins out to buy " + step.item };
    } else if ((here?.x ?? 0) >= Questing.INSTANCE_X) {
        // Inside a quest's own copy of a place there is no bank to go to (A Soul's Bane, seen live).
    // Before a fight too, unless something is attacking it now: a fighter that always chooses its next fight never banked (live
    // 2026-12-19: Mid 3 and Mid 7 carried 150k into combat for hours, the whole stack at risk on a death).
    } else if (!Life.strandedNow(life, now, here) && !["flee", "recover", "bank", "withdraw", "sell", "watch", "leave-scene"].includes(step.do) && !(step.do === "fight" && attacked) && policy.bank !== false && cashErrand({ carried: coinsHeld(sdk), need: Questing.purseFor(step), persona })) {
        step = { do: "bank", items: [], cash: true, why: "banks its cash (" + coinsHeld(sdk) + " coins)" };
    }
    // It knows its bank roughly, as a player does: one it has never looked in it looks in first (Banks.lookFirst).
    // The coins of a purchase it had planned stay out while it looks.
    const look = Banks.lookFirst({ step, bankSource: poss.bankSource, hasBank: policy.bank !== false, attacked, now: Date.now(), lastLook: life?.bankLookAt ?? null });
    if (look) step = { ...look, cashKeep: buyCost(step) };
    const reversed = !attacked && Activity.reversal(step, session.transfers);
    if (reversed) step = { do: "idle", why: reversed };
    if (auto && catalogue && (step.do === "idle" || step.implemented === false) && !skip.has(activity)) {
        skip.add(activity);
        const deferred = planned?.step && chose.goal ? [...(session.deferred ?? []), { key: planned.step.key, why: step.why ?? "could not start" }] : session.deferred;
        const next = await live(ctx, observation, persona, life, account, { ...session, skip, deferred });
        // A quest step it cannot play is named, so the quest is held (Questing.questLogAfter) and not chosen again for nothing.
        next.detours = [{ activity, why: step.why ?? "unsupported step", ...(step.quest ? { quest: step.quest, questName: step.questName ?? null, qh: step.qh ?? null } : {}) }, ...(next.detours ?? [])];
        return next;
    }
    const levels = Object.fromEntries(observation.skills.map(s => [s.name, s.baseLevel]));
    // On the plan: chosen for it, or the chooser landed on the planned entry for its own reasons (a favourite quest that is the step).
    const onPlan = planned?.step && (chose.goal || (chose.key && chose.key === planned.step.entry && planned.step.kind === "quest"));
    const goal = Goals.chain({ persona, levels, coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), activity, step, saved: life?.goal ?? null,
        planned: onPlan ? { objective: planned.step.parents.map(k => knowledge?.lookup?.(k)?.name ?? k.replace(/^ambition\//, "")).join(", "), milestone: Progression.label(planned.step, knowledge?.lookup),
            resumed: life?.progress?.step?.key === planned.step.key } : null });
    // What the planner keeps: parents, the step and its stop rule, what it retired, what it deferred. A goal step that cannot be
    // played now (idle, unsupported) is deferred, so the next decision tries another way toward the same ambitions.
    let progress = planned && !planned.error ? Progression.remember(life?.progress, planned, now) : life?.progress ?? null;
    if (onPlan && (step.do === "idle" || step.implemented === false)) progress = Progression.defer(progress, planned.step.key, step.why ?? "could not start", now);
    for (const d of session.deferred ?? []) if (progress) progress = Progression.defer(progress, d.key, d.why, now);
    // How long it keeps at this step is its own (Agenda.stepLength): a grinder until the bag, its progress or the session stops it, anyone
    // else until it would be bored of the activity, longer for one it likes; a diary or lap-count step keeps its task size.
    step = { ...step, sessionMinutes: Agenda.stepLength({ agenda: session.agenda ?? {}, onActivity: session.onActivity?.[goal.session] ?? 0, liking: persona.likes?.[goal.session] ?? 0,
        task: step.diary || step.laps || step.errand ? step.sessionMinutes ?? null : null }) };
    const result = { step, goal, chatFrom, ...(ctx.routes ? { routes: ctx.routes } : {}), ...(priority ? { priority } : {}),
        ...(planned ? { plan: { step: planned.step ? Progression.label(planned.step, knowledge?.lookup) : null, followed: Boolean(onPlan), parents: (planned.parents ?? []).map(p => p.key),
            retired: (planned.retired ?? []).map(r => r.key + (r.target ? " " + r.target : "")), blocked: (planned.blocked ?? []).slice(0, 3), missing: (planned.missing ?? []).slice(0, 3).map(m => m.why),
            deferred: (planned.deferred ?? []).map(d => d.key), ...(planned.error ? { error: planned.error } : {}) } } : {}),
        // For the panel: objective and errand, loadout, food against its targets, recovery and cooldowns (Activity.diagnostics).
        state: Activity.diagnostics({ step, chose, parents: (planned?.step?.parents ?? []).map(k => knowledge?.lookup?.(k)?.name ?? String(k).replace(/^ambition\//, "")), inventory: inv, wielded, foodWant: step.foodWant ?? Fighting.foodWanted(persona, step), life: life ?? {}, now }),
        ...(progress ? { progress } : {}), chosen: kept ?? { activity: chose.activity, key: chose.key ?? null, ...(chose.methodKey ? { method: chose.methodKey } : {}), at: now, minutes: commitMinutes },
        chose: { activity: chose.activity, why: chose.why, ...(chose.key ? { key: chose.key, alternatives: chose.alternatives, ambition: chose.ambition, left: chose.left } : {}), ...(chose.excluded?.length ? { excluded: chose.excluded } : {}) }, account: mode + "/" + build + (account.change ? " (" + account.change.why + ")" : "") + (account.modeConfirmed === false ? " (unconfirmed: " + account.modeWhy + ")" : ""), bank: poss.bankSource, coins: poss.coins.carried };
    if (!params.act) return { ...result, acted: false };
    Life.runOn(sdk);
    // How long it took to decide and to act, so pacing can be checked from the log (decide is planning and choosing, in-process).
    const decided = Date.now(); result.ms = { decide: decided - t0 };
    if (session.acting) session.acting.step = step;
    session.tell?.({ doing: goal?.session ?? activity, step: Window.inWords(step), why: step.why ?? null, goal: goal?.milestone ?? null });
    // Say what it decided before it acts, so an operator watching a long walk knows where it is going (audit finding 4).
    const goingTo = step.area ?? step.at ?? step.tile ?? null;
    ctx.log?.(JSON.stringify({ deciding: { do: step.do, what: step.target ?? step.questName ?? step.item ?? step.skill ?? null, to: goingTo ? goingTo.x + "," + goingTo.y + "," + (goingTo.z ?? 0) : null,
        why: String(step.why ?? "").slice(0, 80) || null, goal: goal?.milestone ?? null, chose: chose.activity, because: (chose.why ?? []).slice(0, 3),
        for: step.questName ?? (chose.key ? (knowledge?.lookup?.(chose.key)?.name ?? chose.key.replace(/^[^/]+\//, "")) : null), preparing: step.preparing ?? null, plan: planned?.step ? Progression.label(planned.step, knowledge?.lookup) : null } }));
    // Auto Retaliate on for a fight, the combat tab's button (sdk.write.setAutoRetaliate), as most players keep it (owner, 2026-12-20: "can
    // we just make the bots turn it on in combat?"). Off, a bite of food ends its attack and a monster that hits it is not hit back.
    const retaliateOn = () => { try { if (sdk.autoRetaliate?.(sdk.self()) === false) sdk.write.setAutoRetaliate(true); } catch { } };
    // Awareness (the owner's rule): while it does anything but fight, it watches what the client shows each tick: an NPC in view that
    // targets it and offers Attack. Clearly stronger and healthy, it fights back (auto-retaliate does the hitting); otherwise it stops
    // what it is doing (no new clicks: the step ends) and walks away, and the place is remembered (Places: avoided, longer each time).
    // Low after a fight or a flight, with nothing attacking it: eat what it carries before the next errand, as a player tops up between
    // trips (seen live: Hazel walked to the Taverley cauldron at 2 of 12 hitpoints with twelve shrimps in her bag). Under half,
    // up to three quarters. A fighter (about to fight, or banking, fleeing or preparing for one) eats until it is full before it goes
    // back in (the owner, 2026-12-20; Food.eatMore): a fight step eats in its own loop only once it is hurt again.
    const fighter = Food.plannedCombat(step) || activity === "combat" || activity === "slayer" || step.forMethod === "combat" || /^food for/.test(String(step.preparing ?? ""));
    const eatNow = () => Food.eatMore({ hp: sdk.getPlayer?.()?.hitpoints ?? maxHp, max: maxHp, carried: sdk.getInventory().filter(edible).map(it => it.name), fighter, attacked });
    if (fighter ? eatNow() : !attacked && step.do !== "fight" && (me.hitpoints ?? maxHp) < 0.5 * maxHp) {
        const ate = [];
        for (let i = 0; i < 14 && eatNow(); i++) {
            try { await actions.eatFood(Fighting.FOOD); } catch { break; }
            ate.push(sdk.getPlayer?.()?.hitpoints ?? null);
            await sdk.waitForTicks(3);
        }
        if (ate.length) result.toppedUp = ate;
    }
    // Healing can consume the last required portion. Replan before leaving, never mid-defence.
    if (Food.plannedCombat(step) && !attacked) {
        const short = Food.shortAfterHealing(step, { here: sdk.location(sdk.self()), have: sdk.getInventory().filter(edible).length, free: 28 - sdk.getInventory().length, want: Fighting.foodWanted(persona, step), copied: Questing.ownBattle(step) || (sdk.location(sdk.self())?.x ?? 0) >= Questing.INSTANCE_X, stranded: Life.strandedNow(life, now, here), below: World.offSurface(here) });
        if (short) return { ...result, restock: short };
    }
    // Quest Helper, one quest a step at most and each every half hour (Questing.helperDue): what that quest needs goes in its notes.
    // A new session's first ask can be refused ("Select a quest before evaluating": the server closes the old session while the
    // select and the evaluate race), so it asks once more.
    try {
        const qhCache = life?.questHelper ?? {};
        const playing = activity === "questing" && Boolean(chose?.helperQuest);
        const catalog = sdk.getQuestHelper?.()?.catalog?.quests ?? [];
        // No quest list yet (a new session): any stale quest it follows, else Cook's Assistant; the first ask brings the list too.
        const stale = k => !qhCache[k] || Date.now() - (qhCache[k].at ?? 0) > Questing.HELPER_TTL;
        const key = catalog.length ? Questing.helperDue(catalog, qhCache, Date.now(), membersWorld(), playing) : playing ? null : Object.keys(qhCache).find(stale) ?? (stale("cooks_assistant") ? "cooks_assistant" : null);
        // Not every bot at once (seen live: fifty asked as the server came up and every one timed out): a step in four asks.
        if (key && typeof actions.questHelper === "function" && Math.random() < 0.25) {
            let r = await actions.questHelper(key, { timeoutTicks: 30 });
            if (!r?.success && /select a quest/i.test(String(r?.message ?? ""))) r = await actions.questHelper(key, { timeoutTicks: 30 });
            Town.noteGuide(r);
            result.questHelper = { ...qhCache, [key]: r?.success ? Questing.helperEntry(r.result, Date.now()) : { at: Date.now() - Questing.HELPER_TTL + (3 + Math.random() * 5) * 60000, done: false, items: [], failed: String(r?.message ?? "no reply").slice(0, 60) } }; // a failure is asked again in 3 to 8 minutes
        }
    } catch { }
    // Over when the step ends, or when it throws (the caller's `over`, set in its finally): the watchdog and the tracker below poll every
    // tick until then (seen live: steps that threw left both running to the session's end, piling up until ticks ran late).
    let stepDone = false;
    const stepOver = () => stepDone || session.over?.done === true;
    // The monster a cast step aims at: it fights back, as a cast-at monster does, and that is no reason to leave (the watchdog below).
    const casting = { target: null, dash: false };
    const sessionEnd0 = Date.now() + Math.max(0.5, (session?.left ?? Infinity) - 0.25) * 60000;
    const myLevel = Fighting.combatLevel(lvAll);
    // The wiki's word on whether a monster attacks on sight (sdk.data.db.monsters, by its id, else its name); unknown: not aggressive.
    let loomTicks = 0;
    const aggressiveNpc = n => { try { return world.monsters({ npc: n.id ?? n.name }).some(m => m.aggressive); } catch { return false; } };
    const atItsBank = () => { try { return Danger.atCounter(sdk.location(sdk.self()), result.bankAt); } catch { return false; } };
    // The most it hits for, at its level, by the same facts; null when unknown.
    const hitOf = n => { try { const rows = world.monsters({ npc: n.id ?? n.name }).filter(m => m.combatLevel === n.combatLevel && Number.isFinite(m.maxHit)); return rows.length ? Math.max(...rows.map(m => m.maxHit)) : null; } catch { return null; } };
    const withHit = n => n ? { ...n, maxHit: hitOf(n) } : n;
    const praying = {};
    danger.stand = Questing.standsFor(step, life?.questLog?.[step.quest]);
    const watchdog = (async () => {
        if (step.do === "fight" || step.do === "flee") return;
        while (!stepOver() && Date.now() < sessionEnd0) {
            await sdk.waitForTicks(1);
            if (stepOver()) return;
            const me = sdk.getPlayer?.() ?? {}, atBank = atItsBank();
            const npcs = sdk.getNearbyNpcs?.({ radius: 10 }) ?? [];
            const attacker = withHit(Danger.threats({ npcs, me })[0]);
            // Outrun on a long walk: what it was leaving is far behind, so the clicks at the walk's end are made.
            if (danger.flee && Danger.leftBehind(danger.fleeAt, me.x == null ? null : me, attacker ? [attacker] : [])) danger.flee = null;
            if (/^qh-/.test(step.do ?? "")) { try { await Questing.prayThrough({ sdk, actions: ctx.actions, step, attacker, state: praying, shield: Fighting.formPrayer({ sdk, step }) ?? Questing.shieldFrom({ attackers: Fighting.nextToStrike({ sdk, step, attackers: Danger.threats({ npcs: sdk.getNearbyNpcs?.({ radius: 15 }) ?? [], me }) }), monsters: q => world.monsters(q), prayer: sdk.getSkill?.("prayer")?.baseLevel ?? 1 }) }); } catch { } }
            if (Sneaking.jailed(me)) { danger.flee = null; continue; }
            if (danger.flee) continue;
            if (danger.stand && (me.hitpoints ?? maxHp) / maxHp >= 0.5) continue; // Questing.standsFor
            if (Questing.midTalk({ sdk, step, hp: (me.hitpoints ?? maxHp) / maxHp }) || Questing.diesHere(step)) continue;
            // Nothing on it yet: an aggressive monster it sees coming that it would not fight is left before it attacks (Danger.looming;
            // owner 2026-12-21: "they can see their screens"), every other tick.
            if (!attacker && ++loomTicks % 2 === 0 && !casting.dash) {
                const food = sdk.getInventory().filter(i => Fighting.FOOD.test(i.name)).length;
                const seen = Danger.looming({ npcs, me, level: myLevel, hp: (me.hitpoints ?? maxHp) / maxHp, rules: policy, persona, doing: Questing.watchedAs(step), food, atBank, hitOf, own: n => Questing.ownFight(step, n), aggressive: aggressiveNpc });
                if (seen && seen.index !== casting.target) {
                    try { const l = sdk.location(sdk.self()); danger.fleeAt = { x: l.x, y: l.y, z: l.z ?? 0 }; } catch { }
                    danger.lastAttacker = { name: seen.name ?? null, level: seen.combatLevel ?? null, at: danger.fleeAt ?? null };
                    danger.flee = { ...seen, seen: true }; continue;
                }
            }
            if (!attacker || attacker.index === casting.target) continue;
            if (attacker.index === danger.truce) continue; // it talks to them (Questing.holdFire)
            danger.lastAttacker = { name: attacker.name ?? null, level: attacker.combatLevel ?? null, at: Number.isFinite(attacker.x) ? { x: attacker.x, y: attacker.y, z: attacker.z ?? 0 } : null };
            // Attacked while busy: below half its hitpoints it eats, as a player does between clicks (a fight eats in its own loop).
            const food = sdk.getInventory().filter(i => Fighting.FOOD.test(i.name)).length;
            if (food && (me.hitpoints ?? maxHp) / maxHp < 0.5) { try { await actions.eatFood(Fighting.FOOD); } catch { } }
            const r = Danger.respond({ attacker, level: myLevel, hitpoints: sdk.getPlayer?.()?.hitpoints ?? null, hp: (sdk.getPlayer?.()?.hitpoints ?? me.hitpoints ?? maxHp) / maxHp, rules: policy, persona, doing: Questing.watchedAs(step), food, atBank, own: danger.nextIsFight === attacker.name || Questing.ownFight(step, attacker), shut: Danger.inCopy(me) });
            // Where it was attacked, kept now: the step may walk on (to the Grand Exchange, say) before it leaves, and the danger is
            // remembered where it was met, not where the step ended (seen live: Mid 7 remembered a big wolf at the GE and refused it).
            if (r === "flee" && !casting.dash) { try { const l = sdk.location(sdk.self()); danger.fleeAt = { x: l.x, y: l.y, z: l.z ?? 0 }; } catch { } danger.flee = attacker; continue; }
            if (r === "fight" && !danger.fought.includes(attacker.index)) { danger.fought.push(attacker.index); retaliateOn(); }
        }
    })();
    watchdog.catch(() => {});
    // Where it last stood alive: TSPS respawns a dead player in Lumbridge at once, so the tile before the LAST jump of more than 30
    // tiles in a tick is where its gravestone lies. Not the first: a ladder down to a dungeon is a jump too (seen live: a bot
    // died in Taverley Dungeon and went back to the ground above the ladder). Only a death message makes it a grave. Best of all, the
    // tile where its hitpoints first read 0 (TSPS plays the death animation four ticks before the respawn): a death near Lumbridge is
    // no 30-tile jump (seen live: a bot died at the Lumbridge oaks, 20 tiles away, and looked for its grave at the respawn).
    let lastAlive = null, beforeJump = null, fell = null, fellOn = null, settled = false;
    const stepSince = lastSerial(sdk);
    const tracker = (async () => {
        while (!settled && session.over?.done !== true && Date.now() < sessionEnd0) {
            const me = sdk.getPlayer?.() ?? {};
            if (me.x != null) {
                if (me.hitpoints === 0 && !fell) fellOn = onMap(sdk, { x: me.x, y: me.y, z: me.z ?? 0 }); // while the copy still stands
                if (me.hitpoints === 0 && !fell) fell = { x: me.x, y: me.y, z: me.z ?? 0 };
                if (lastAlive && Math.max(Math.abs(me.x - lastAlive.x), Math.abs(me.y - lastAlive.y)) > 30) beforeJump = lastAlive;
                lastAlive = { x: me.x, y: me.y, z: me.z ?? 0 };
            }
            await sdk.waitForTicks(1);
        }
    })();
    tracker.catch(() => {});
    // Long walks get long enough (Activity.walkMs), measured from where the step began.
    const walkMs = to => Activity.walkMs(here, to);
    const wornAgain = await Danger.wearAgain({ sdk, actions: ctx.actions, wear: life?.wear, text: step.why });
    if (wornAgain) result.wornAgain = wornAgain;
    // A step never outlasts the character's own session (session.left minutes, less a margin to judge and save it): the step then ends
    // on its own and is judged, rather than the whole run being cut off mid-step.
    const sessionEnd = Date.now() + Math.max(0.5, (session?.left ?? Infinity) - 0.25) * 60000;
    // A walk to another floor goes through the SDK's walk, whose route planner takes stairs and ladders: the walk_to child ignores
    // the floor (SDK row 9; seen live, bud on Falador castle floor 1 sent to an egg on the ground wandered along floor 1).
    const tileBlocked = t => { try { return sdk.tileBlocked?.(sdk.self(), { x: t.x, y: t.y, z: t.z ?? 0 }) === true; } catch { return false; } };
    // Whether the client sees room for a fire on a tile (no fire, object or bank floor); unknown counts as clear, the game answers.
    const fireClear = t => { try { return sdk.fireTileClear?.(sdk.self(), { x: t.x, y: t.y, z: t.z ?? 0 }) !== false; } catch { return true; } };
    // `rush`: a tile it goes to whatever is there (its gravestone, where it died): the danger round it is neither avoided nor refused.
    // A walk the game's route refused for requirements answers every further walk into that region this step (Places.gatedWalks).
    const refused = Places.gatedWalks();
    const walkTile = async (tile, tolerance, ms, depth = 0, rush = null) => {
        const before = refused.known(tile);
        if (before) return before;
        const origin = sdk.location(sdk.self());
        const checked = depth === 0 && !rush && !["flee", "recover", "leave-scene"].includes(step.do);
        if (checked && Places.unsafeApproach(places, origin, tile, Date.now())) return "failed: danger on the way (recently refused approach)";
        const broke = async () => { const out = await Sneaking.breakJail({ sdk, actions, edible }); if (out) result.jail = out; return out; };
        const outcome = depth === 0 ? await Sneaking.walkFromJail({ sdk, out: broke, walk: () => walkOnce(tile, tolerance, ms, depth, rush) }) : await walkOnce(tile, tolerance, ms, depth, rush);
        if (checked && /^failed: danger (there|on the way)/.test(outcome)) {
            places = Places.note(places, Places.crossing(origin, tile), false, Date.now());
        }
        return refused.note(tile, outcome);
    };
    const walkOnce = async (tile, tolerance, ms, depth = 0, rush = null) => {
        const z = tile.z ?? 0, from = (() => { try { return sdk.location(sdk.self()).z ?? 0; } catch { return here.z ?? 0; } })();
        // A target tile the planner cannot reach (a bank booth, a counter) is walked to by a reachable tile beside it: the nearest of the
        // tiles within 4 that the planner can route to (seen live: "No route" to the booth tile itself, planned beside it).
        // Already there (within the tolerance, same floor): no walk and no route search, as a player standing at the tree just clicks it.
        const at = (() => { try { return sdk.location(sdk.self()); } catch { return null; } })();
        if (at && (at.z ?? 0) === z && Math.max(Math.abs(at.x - tile.x), Math.abs(at.y - tile.y)) <= (tolerance === 0 ? 0 : Math.max(1, tolerance))) return "ok";
        tile = await reachableNear(plan, tile, tileBlocked, tile.beside === true);
        // Not the same tile every time: a player clicks somewhere near where it is going (within the tolerance it already allows). Moved
        // after the reachable tile is found, and only onto an open tile: moved first, a counter's target could land behind it (live
        // 2026-12-18: a bot at Varrock East bank).
        if (tolerance >= 2) { const d = () => Math.floor(Math.random() * 3) - 1, moved = { ...tile, x: tile.x + d(), y: tile.y + d() }; if (!tileBlocked(moved)) tile = moved; }
        // Around what attacked it or killed it on the way before (Danger.remember: the monster, where, how strong): a walk whose route
        // passes one goes by a tile off to the side; where it died, or a monster far stronger, it does not go through at all (the step
        // fails and is judged as an unreachable one). Only when a remembered danger lies near the way: other walks plan nothing more.
        if (depth < 2 && at && (at.z ?? 0) === z && typeof plan === "function" && Math.max(Math.abs(at.x - tile.x), Math.abs(at.y - tile.y)) > 10) {
            // Not one it stands in already (it fled only so far, or works beside it): walking out of it is always allowed.
            const mine = Fighting.combatLevel(lvAll), open = d => !Danger.onRoute([at], [d]) && !(rush && Danger.onRoute([rush], [d]));
            const met = Danger.toAvoid(life?.dangers, { level: mine, persona, now: Date.now() }).filter(open);
            // And packs far above its level that the map shows, before they ever attacked it (Danger.mapped).
            const packs = mine < DEADLY_BELOW ? Danger.mapped(world.packs?.(mine)).filter(d => open(d) && !Danger.onRoute([tile], [d]) && Danger.nearWay(at, tile, [d])) : [];
            const dangers = [...met, ...packs];
            if (dangers.length && Danger.nearWay(at, tile, dangers)) {
                const tilesOf = r => (r?.legs ?? []).filter(l => l.kind === "walk").flatMap(l => l.tiles ?? []);
                const routeOf = async t => { try { return await plan(t.x, t.y, z); } catch { return null; } };
                const refuse = d => Danger.refuses(d, { level: mine, step });
                const there = Danger.onRoute([tile], met), route = there ? [] : tilesOf(await routeOf(tile));
                const hit = Danger.onRoute(route, met) ?? Danger.onRoute(route, packs);
                if (there && refuse(there)) return "failed: danger there (" + there.name + (there.died ? " killed it" : "") + " near " + there.x + "," + there.y + ")";
                if (hit) {
                    let by = null;
                    for (const t of Danger.detours(at, tile, hit)) {
                        if (tileBlocked(t)) continue;
                        const r = await routeOf(t);
                        if (r?.result === "planned" && !Danger.onRoute(tilesOf(r), hit.mapped ? dangers : met)) { by = t; break; }
                    }
                    (result.dangerDetours ??= []).push(hit.name + " at " + hit.x + "," + hit.y + (by ? ": by " + by.x + "," + by.y : refuse(hit) ? ": refused" : ": went through"));
                    if (by) { const w = await walkTile(by, 3, ms, depth + 1, rush); return w.startsWith("failed") ? w : walkTile(tile, tolerance, ms, depth + 1, rush); }
                    if (refuse(hit)) return "failed: danger on the way (" + hit.name + (hit.died ? " killed it" : "") + " near " + hit.x + "," + hit.y + ")";
                }
            }
        }
        // Nor a long way past what would kill it, known from the map and the wiki before it was ever attacked there (Danger.deadlyWay).
        if (!rush && at && (at.z ?? 0) === z && typeof plan === "function" && step.do !== "recover" && Fighting.combatLevel(lvAll) < DEADLY_BELOW
            && Danger.checksWay(at, tile, { depth, level: Fighting.combatLevel(lvAll), hunted: world.hunted })) {
            const way = await (async () => { try { return await plan(tile.x, tile.y, z); } catch { return null; } })();
            const deadly = Danger.deadlyWay((way?.legs ?? []).filter(l => l.kind === "walk").flatMap(l => l.tiles ?? []), { level: Fighting.combatLevel(lvAll), hunted: world.hunted });
            if (deadly) return "failed: danger on the way (monsters far above its level near " + deadly.x + "," + deadly.y + ")";
        }
        // A walk on this floor takes the walk_to child while the step's budget fits its 500 ticks; a longer one (across the map) takes
        // the SDK's walk with the whole budget, or the child gives up halfway (seen live: Mid 4, Tamsin, a bot at 300 s).
        // Which walk, whether by teleport, and for how long: Activity.walkChoice.
        (result.walkTargets ??= []).push(tile.x + "," + tile.y + "," + z);
        const walkDist = at ? Math.max(Math.abs(tile.x - at.x), Math.abs(tile.y - at.y)) : 0;
        // Near a bank before a long trip, it takes out what gets it there faster first: the runes of a teleport that lands near where it
        // is going (Supplies.travelKit, from the bank it remembers); the walk below then casts it. Once a step, never on the way to a bank.
        if (depth === 0 && !rush && at && walkDist >= TRAVEL_MIN_TRIP && policy.bank !== false && !result.travelKit && !inDeathsOffice(sdk)) {
            const bankAt = Banks.banksToTry({ world, here: World.surface(at), places, now: Date.now(), wilderness: policy.wilderness, radius: 25 })[0] ?? null;
            const carriedOf = n => (sdk.getInventory?.() ?? []).filter(i => String(i?.name ?? "").toLowerCase() === String(n).toLowerCase()).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0);
            const spellbook = (() => { try { return sdk.spellbook?.(sdk.self()) ?? "normal"; } catch { return "normal"; } })();
            const kit = travelKit({ from: at, to: tile, magic: skillLevel("magic"), spellbook, members: membersWorld(), carried: carriedOf, banked: n => poss.holds?.(n)?.banked ?? null,
                worn: sdk.getEquipment?.() ?? [], bankAt, spells: world.methods("magic") ?? [], doing: step.do, free: 28 - (sdk.getInventory?.() ?? []).length });
            if (kit) {
                result.travelKit = kit.why;
                // The detour to the bank is not the step's own walk: what it wrote about banks and walks is put back.
                const kept = { bankAt: result.bankAt, bank: result.bank, walk: result.walk };
                const bank = await toBank({});
                if (bank.opened) {
                    const missed = [];
                    for (const n of kit.items) if (!(await Activity.received(sdk, n, () => actions.withdrawItem(Activity.exactly(n), kit.amounts[n]))).gained) missed.push(n);
                    if (missed.length) result.travelKit += " (did not get " + missed.join(", ") + ")";
                    await sdk.waitForTicks(1);
                    result.bankSnapshot = remember(possessions({ bankOpen: true, bank: sdk.getBankItems() }), sdk.worldCycle?.());
                    await actions.closeBank();
                } else result.travelKit += " (the bank did not open)";
                Object.assign(result, kept);
                return walkOnce(tile, tolerance, ms, depth + 1, rush);
            }
        }
        const how = Activity.walkChoice({ at: at ?? { ...here, z: from }, to: tile, ms, leftMs: sessionEnd - Date.now(), rush: Boolean(rush), office: inDeathsOffice(sdk), runes: hasTeleportRunes(sdk.getInventory?.() ?? [], skillLevel("magic")) && !Questing.runesOwed(sdk.getInventory?.() ?? [], helperItems?.all) });
        return sendWalk({ run, actions, through: throughQuestion, note: line => (result.ms.children ??= []).push(line) }, { tile, tolerance, ms, how, pays: /^qh-/.test(step.do) || step.fare > 0 });
    };
    // A walk to a work area (a gathering site, a fight's monsters) that failed because there is no way there (not a slow walk): its block
    // is noted cut off, so the next site is chosen elsewhere (Gathering.placeFor, monsterArea). The route is the one the walk just asked for, remembered, so this costs no new search.
    // The walk's own answer names the requirement ("The way to ... needs: Grapple Broken Raft (...)"): gated at once. Asking the planner
    // again could come back as the search budget spent (seen live: Mid 2 tried four desert blocks past the same raft, each
    // only "cut", never gated).
    // Only an item on the way (the Shantay pass): not gated; it buys the item and comes back (Places.itemNeeds, life.travelItems).
    const routeFailed = async (area, walk) => {
        const onlyItems = Places.itemNeeds(/needs: (.*)$/.exec(String(walk ?? ""))?.[1]);
        // A boat fare it can pay: the place stays, and the next step fetches the coins (life.fares).
        result.fareAsked = Life.fareAsked(walk, area, { carried: coinsHeld(sdk), banked: poss.coins.banked });
        if (result.fareAsked) { result.cutOff = "needs its fare: " + result.fareAsked.amount + " coins"; return; }
        const needsOnWay = onlyItems ? null : Places.walkNeeds(places, walk, area, now);
        // Its block is noted tried (out for a while, not gated): if it cannot buy the item it works elsewhere meanwhile.
        if (onlyItems) { result.travelItems = onlyItems; result.cutOff = "needs items: " + onlyItems.map(i => i.name).join(", "); places = Places.note(places, Places.cutKey(area.x, area.y), false, now); }
        else if (needsOnWay) { places = needsOnWay.places; result.cutOff = "needs-requirements"; result.gated = needsOnWay.needs; }
        else if (/^failed: (danger|leaving)/.test(String(walk ?? ""))) result.cutOff = "unsafe approach";
        else if (/^failed/.test(String(walk ?? "")) && typeof plan === "function") {
            const r = await plan(area.x, area.y, area.z ?? 0, REACH).catch(() => null);
            if (r && r.result !== "planned" && r.reason !== "search-limit") {
                places = Places.note(places, Places.cutKey(area.x, area.y), false, now); result.cutOff = r.result;
                // Past a requirement it does not meet: every site beyond it is out, not only this block (Places.gate).
                const gatedText = r.result === "needs-requirements" ? (r.needs ?? []).map(n => n.menu + " (" + (n.unmet ?? []).join(", ") + ")").join("; ") : "";
                const items = gatedText ? Places.itemNeeds(gatedText) : null;
                if (items) { result.travelItems = items; result.cutOff = "needs items: " + items.map(i => i.name).join(", "); places = Places.note(places, Places.cutKey(area.x, area.y), false, now); }
                else if (r.result === "needs-requirements") { places = Places.gate(places, area.x, area.y, now); result.gated = gatedText; }
            }
        }
    };
    // A door or gate that asks a question on the way (Femi at the Gnome Stronghold gate, seen live): walk_to's walk closes the
    // question and fails. Once more with the SDK's walk told to stop there (stopOnQuestion; an SDK without it ignores the option and
    // this ends as before): answer as a player does and watch the scene it starts, click the door it stopped at, and walk on.
    // Null when nothing asked, so the caller keeps its own failure.
    const throughQuestion = async (tile, tolerance, ms) => {
        const opts = { z: tile.z ?? 0, run: true, stopOnQuestion: true, timeoutTicks: Activity.walkBudget(ms, sessionEnd - Date.now()).ticks };
        return Questing.throughQuestion({ sdk, actions, tile, tolerance, opts, watch: watchScene, result, prefer: step?.prefer });
    };
    // Gathering as a player does, one click at a time (the SDK's gather returns when the rock or tree is spent), checking between clicks
    // whether it must leave (Danger); the GatherScript child could not be stopped mid-trip.
    // A members world gives 8 exchange slots, a free one 3 (Exchange.SLOTS): what the world list shows a player.
    // Bird's nests that fell while it chopped (Gathering.nests): picked up, a log dropped for one when the bag is full.
    const takeNests = async (products = []) => {
        const here2 = (() => { try { return sdk.location(sdk.self()); } catch { return null; } })();
        const { take, drop } = Gathering.nests(sdk.getGroundItems?.({ radius: 5 }) ?? [], sdk.getInventory(), products, here2);
        if (!take.length) return 0;
        if (drop) { try { await actions.dropItem(Activity.exactly(drop), 1); await sdk.waitForTicks(1); } catch { /* the pickup says */ } }
        let took = 0;
        for (const nest of take) {
            if (sdk.getInventory().length >= 28) break;
            try { const r = await actions.pickupItem(nest, { timeoutTicks: 15 }); if (r?.success) took += 1; } catch { /* gone, or another's */ }
        }
        result.nests = (result.nests ?? 0) + took;
        return took;
    };
    const gatherLoop = async ({ target, option, npc = false, tool = null, area = null, ms = 600000, watch = null, products = [] }) => {
        const end = Date.now() + Math.min(ms, sessionEnd - Date.now()), re = new RegExp("^" + target + "$", "i");
        const patience = Gathering.patience(step);
        let fails = 0, got = 0, seen = null, beside = false, missed = null; // missed: why the last click gave nothing, for the log
        // A stall's owner or a guard that can see it (Gathering.watcherOf, read.skillMethods at.watch): it waits beside the stall until
        // nobody looks, as a thief does, instead of stealing in view and being attacked (live probes 2026-12-19).
        // A guard two tiles past the game's radius may walk into it before the theft lands (Gathering.watcherOf's margin).
        const GUARD_MARGIN = 2;
        const watcher = (margin, spot = null) => {
            const at = spot ?? (() => { try { return sdk.location(sdk.self()); } catch { return null; } })();
            if (!at) return null;
            const clear = (from, to) => { try { return sdk.projectileClear(sdk.self(), from, to) !== false; } catch { return true; } };
            return Gathering.watcherOf(watch, sdk.getNearbyNpcs?.({ radius: (watch.radius ?? 5) + GUARD_MARGIN + 1 }) ?? [], { ...at, index: sdk.getPlayer?.()?.index }, clear, margin);
        };
        while (Date.now() < end && sdk.getInventory().length < 28 && !danger.flee && fails < patience) {
            if (watch) {
                if (area && !beside) { await walkTile(area, 1, 60000); beside = true; }
                // Watched where it stands: round to a side of the stall nobody sees, looked for again at every wait.
                const round = async () => {
                    if (npc || !watcher(0)) return;
                    const side = Gathering.quietSide({ stall: Gathering.usableTarget(sdk, re, option, npc, tool), me: sdk.location(sdk.self()), watcherAt: t => watcher(0, t), blocked: tileBlocked });
                    if (side) await actions.walkTo(side.x, side.y, 0, { z: side.z, timeoutTicks: 8 }).catch(() => null);
                };
                const w = await Gathering.untilUnseen({ watcher, wait: async n => { await sdk.waitForTicks(n); await round(); }, stop: () => Boolean(danger.flee), margin: GUARD_MARGIN });
                if (w) { seen = w.name; break; }
            }
            const selected = Gathering.usableTarget(sdk, re, option, npc, tool);
            const r = selected ? await actions.gather(selected, Gathering.labelOf(selected, option) ?? option, { npc })
                : { success: false, reason: "not_found" };
            if (!npc) await takeNests(products);
            if (r?.success) { fails = 0; got += 1; continue; }
            fails += 1; missed = r?.reason ?? r?.message ?? null;
            if (r?.reason === "fleeing") break;
            if (area && fails === 1 && (r?.reason === "not_found" || r?.reason === "cant_reach")) {
                const w = await walkTile(area, 2, 60000);
                if (w !== "ok") break;
            }
            // A stall, rock or tree it emptied comes back: wait for it as a player does (live probe 2026-12-19: Keldagrim's Bakery stall,
            // back in 16 ticks, missed 5 times within a few ticks of the theft and was then avoided). Five misses cover 20 ticks.
            await sdk.waitForTicks(4);
        }
        // One that fell as the bag filled is still there: a log is dropped for it.
        if (!npc && !danger.flee) await takeNests(products);
        return danger.flee ? "left: " + (danger.flee.name ?? "attacked") : got ? "ok" : seen ? "watched: " + seen : "nothing: " + fails + " misses" + (missed ? " (" + String(missed).slice(0, 40) + ")" : "");
    };
    const run = async (id, args, ms) => { const t = Date.now(); try { await ctx.runScript(id, args, { forMs: Math.max(5000, Math.min(ms, sessionEnd - Date.now())) }); return "ok"; } catch (error) { return id === "walk_to" ? Places.walkFailure(error?.message ?? error) : "failed: " + String(error?.message ?? error).slice(0, 100); } finally { (result.ms.children ??= []).push(id + " " + (Date.now() - t)); } };
    // Reach a thing it could not use from where it stands (a fence, a wall, a closed door between): walk to it with the SDK's walk, whose
    // route planner opens the gates and doors on the way (Doors.PlayerSdk.js), as a player clicks the ground beside it; then the caller
    // clicks it again. Never a guessed "nearest gate". `target` is what the client shows (an NPC or loc entry, with its tile).
    // A cutscene or scripted scene (Romeo & Juliet: Juliet drinking the potion, then the crypt; seen 2026-12-18): the scene moves on only as
    // its lines are continued and pauses up to 16 ticks between them, NPC options hidden. A player watches: no walks or clicks, only
    // Continue, until no line has come for `quiet` ticks. Benvolio walked off in a pause and stood in the crypt with no line to continue.
    // `most` bounds the wait for a scene to begin; one that is talking is read to its end, as a player does (A Ruff Situation's
    // first cutscene is longer than 40 lines: cut off, the next click began it again, for good, seen live). 900 ticks is a guard.
    // The game said the bag is full: the scene is over, and watching on only replays it (seen live: A Ruff Situation stage 40,
    // "You don't have room to take the stray puppy right now", then 900 ticks of an empty statement). The next cycle makes room.
    // What Quest Helper would have seen of this step's talk (Questing.listener); set by a Quest Helper step, below.
    let ear = null;
    const watchScene = (most = 40, quiet = 18, prefer = [], heard = null, tries = 0) => {
        const since = lastSerial(sdk);
        if (Questing.tellsPortions(step.why)) result.recipe = step.why;
        return Questing.readScene({ sdk, actions, result, most, quiet, prefer, quiz: step.quiz ?? [], unless: step.unless ?? [], heard, tries, ear, full: () => noRoom(sdk, since), text: step.why ?? "",
            struck: () => { const me = sdk.getPlayer?.() ?? {}; return Danger.inCopy(me) && Danger.threats({ npcs: sdk.getNearbyNpcs?.({ radius: 10 }) ?? [], me }).length > 0; } });
    };
    const approach = async target => {
        if (!target) return false;
        const start = sdk.location(sdk.self());
        if ((start.z ?? 0) === (target.z ?? 0) && Math.max(Math.abs(start.x - target.x), Math.abs(start.y - target.y)) <= 1) return false;
        const up = () => Questing.walkUp(near => actions.walkTo(target.x, target.y, near, { z: target.z ?? here.z ?? 0, run: true, timeoutTicks: 40 }));
        let w = await up();
        if (w?.success === false && (await Questing.wornWay({ sdk, actions, walk: walkTile, message: w.message }) || await Questing.ownWay({ sdk, actions, questName: step.questName, message: w.message }))) { result.through = "its quest's own way"; w = await up(); }
        result.approach = (target.name ?? "it") + "@" + target.x + "," + target.y + ": " + String(w?.message ?? (w?.success ? "walked" : "not walked")).slice(0, 50);
        return Boolean(w?.success);
    };
    const triedDoors = new Set(), triedObstacles = new Set();
    // A door or an obstacle may ask something first: answered with the step's own words.
    const answer = async () => { result.lines = await watchScene(40, 4, step.prefer ?? []); };
    const across = (target, back = false) => pastObstacle({ sdk, actions, target, tried: triedObstacles, result, talkOn: answer, back, keep: step?.keep });
    const openBarrier = target => tryBarrier({ sdk, actions, target, triedDoors, places, result, talkOn: answer, maze: /No route/.test(result.approach ?? ""),
        failed: key => { places = Places.note(places, key, false, Date.now()); } });
    const { cantReach } = Questing;
    const throughDoors = async (click, redo, target, { timeoutToo = false } = {}) => {
        if (!target || !(cantReach(click) || (timeoutToo && click?.reason === "timeout"))) return click;
        const since = lastSerial(sdk);
        return Questing.wayTo({ click, redo, near: Places.closeBy(sdk.location(sdk.self()), target), otherSide: () => otherSide({ sdk, actions, plan, target, result }), approach: () => approach(target), overCounter: () => Questing.overCounter({ sdk, actions, plan, target, result }),
            openBarrier: () => openBarrier(target), across: async () => await overRocks({ sdk, actions, target, result }) || across(target), denied: () => Places.guildDenial(sdk.getChat?.({ limit: 10 }) ?? [], since) > 0 });
    };
    // Walk to the nearest usable bank and open it; the bank is remembered as working or not (Places), so a bank that fails is not
    // tried again straight away.
    // `deposit`: it only puts items away, so a deposit box serves too (the SDK's openBank opens the nearest thing offering Bank, then
    // a box). A box shows no bank, so what it opened says whether the bank was seen (`box`).
    const toBank = async ({ deposit = false, tries = 0 } = {}) => {
        let missed = [];
        const { found: bank, climbed } = await Questing.fromBelow({ sdk, actions, find: async at => { missed = []; return await nearestBank(world, plan, at, { places, now, wilderness: policy.wilderness, coins: poss.coins.carried, kinds: deposit ? ["bank", "deposit"] : ["bank"], missed }); } });
        if (climbed) result.climbed = climbed;
        for (const k of missed) places = Places.note(places, k, false, now);
        result.bankAt = bank;
        // None found among those searched, with more left to search: not stranded, the next step goes on down the list.
        if (!bank) { result.bank = missed.more ? "no bank found yet (" + missed.more + " more to look at)" : "no bank known nearby"; result.from = { x: here.x, y: here.y }; result.stranded = !missed.more || Life.bankMissed(Life.bankMissAfter(life?.bankMiss, result)); return { opened: false }; }
        result.walk = await walkTile({ x: bank.x, y: bank.y, z: bank.z, beside: bank.loc === true }, bank.loc ? 1 : 3, walkMs(bank));
        if (Questing.shutIn(sdk.location(sdk.self()), result.walk, step.questName)) { result.bank = "shut in: " + result.walk; result.stranded = true; return { opened: false }; }
        if (/^failed: No route from/.test(String(result.walk))) { result.from = { x: here.x, y: here.y }; if (Life.bankMissed(Life.bankMissAfter(life?.bankMiss, result))) { result.bank = "shut in: " + result.walk; result.stranded = true; return { opened: false }; } }
        // What it was leaving on the way here (a bank is where it would run to): the counter's own rule decides again.
        if (danger.flee && atItsBank()) {
            const hp = (sdk.getPlayer?.()?.hitpoints ?? maxHp) / maxHp;
            if (Danger.respond({ attacker: danger.flee, level: myLevel, hp, rules: policy, persona, doing: step.do, atBank: true }) === "ignore") danger.flee = null;
        }
        const opened = sdk.isBankOpen() ? { success: true } : result.walk !== "ok" ? { success: false, message: result.walk } : await actions.openBank(deposit ? { depositBox: true } : {});
        if (opened?.success) result.bankOpened = true;
        if (!opened?.success) result.bank = "could not open: " + (opened?.message ?? "no bank");
        // A bank behind something it lacks (the Cooks' Guild's booth from outside, "I can't reach that!"; the Crafting Guild's chest at
        // crafting 40; a members' bank) will not open next time either: out for long at once, not retried every half hour (live
        // 2026-12-20: a bot, Fresh 2, LpAlkh 5496 and a bot at the Cooks' Guild booth, 31 failed bank steps in one run).
        // Any other bank it can get to serves (owner, 2026-12-20): a hard requirement (a level, a quest, membership) puts this one out at
        // once; "I can't reach that!" may be only the wrong side of the counter, so out for long only the second time in a row.
        const why = opened?.success ? null : Refusal.classify(opened?.message).kind;
        places = Places.note(places, bank.k, Boolean(opened?.success), now);
        if (["skill", "quest", "members"].includes(why) || (why === "reach" && Places.streak(places, bank.k) >= 2)) places = Places.never(places, bank.k, now);
        if (!opened?.success && !danger.flee && Banks.tryAnother({ message: opened?.message, tries }) && !sdk.isBankOpen()) {
            result.firstBankFailure ??= result.bank;
            delete result.bank;
            return toBank({ deposit, tries: tries + 1 });
        }
        return { opened: Boolean(opened?.success), bank, box: opened?.kind === "deposit_box" };
    };
    // At a bank for any reason: the coins over its float go in (Supplies.cashToBank), but for those of a purchase it is making room for
    // (`cashKeep`), and unless the step takes coins out.
    const bankCash = async () => {
        const extra = cashToBank({ carried: coinsHeld(sdk), need: Math.max(step.cashKeep ?? 0, Questing.purseFor(step)), persona });
        if (extra <= 0) return;
        const put = await actions.depositItem(/^coins$/i, extra);
        if (put?.success !== false) result.cashBanked = extra;
    };
    // A diary task's phase: the diary tab's count before and after it says whether the game counted it.
    const diaryTask = step.diary ? Objectives.DIARY_TASKS.find(r => r.key === step.diary) : null;
    const diaryNow = () => { try { return Objectives.diaryCount(sdk.diaryStates?.({ tier: diaryTask.tier }), diaryTask); } catch { return null; } };
    const diaryBefore = diaryTask ? diaryNow() : null;
    if (step.do === "fetch") {
        await fetchSpawn({ sdk, actions, step, result, walk: () => walkTile(step.tile, 1, walkMs(step.tile)), blocked: tileBlocked });
        // A spawn found empty is remembered for a while (it may respawn, or the world may change), so the next step tries elsewhere.
        places = Places.note(places, Places.key("spawn", step.tile.x, step.tile.y), result.got, now);
    } else if (step.do === "buy" && step.via === "ge" && step.implemented) {
        // A quest item off the Grand Exchange: walk to it, place a buy offer a little over the stored quote, wait for it, collect it.
        const GE = EXCHANGE_AT;
        result.walk = await walkTile(GE, 6, walkMs(GE));
        if (result.walk === "ok" && !danger.flee) {
            // Tracked by its slot and item; a pending offer for the item is reconciled first; the reserve is never spent (Exchange).
            // Bid from the Exchange's own guide when it is higher than the quote: a bid under the guide may never fill (GrandExchange.plugin.js
            // fillDelayMs; seen live: Stress 2 bid 136 for an Iron longsword, cancelled unfilled each time).
            const ge = await Exchange.buy({ sdk, actions, item: step.item, quantity: step.amount ?? 1, quote: Math.max(step.price ?? 0, buyGuide(world.itemId(step.item)) ?? 0) || step.price, carried: coinsHeld(sdk), reserve: reserve({ persona }).coins, budget: step.budget ?? null, members: membersWorld(), ages: life?.offers, maxAgeMs: Exchange.offerAge(persona) });
            result.offer = ge.why;
            result.ge = { slot: ge.slot, price: ge.price, got: ge.got, ...(ge.shown ? { shown: ge.shown } : {}), ...(ge.reconciled ? { reconciled: true } : {}), ...(ge.cancelled ? { cancelled: true } : {}) };
            result.bought = ge.bought || Boolean(ge.banked);
            if (!result.bought) result.shop = ge.why;
            await actions.closeInterface?.();
            // Sent to the bank by the exchange, for a full bag: looked at there, so it knows of it.
            if (ge.banked && policy.bank !== false && (await actions.openBank({}))?.success) {
                await sdk.waitForTicks(1);
                result.bankSnapshot = remember(possessions({ bankOpen: true, bank: sdk.getBankItems() }), sdk.worldCycle?.());
                await actions.closeBank();
            }
        }
    } else if (step.do === "ge-sell") {
        // A haul sold on the Grand Exchange (Gathering.haulEnd): at the exchange, its banked load taken out as notes from a banker there,
        // one offer per item, a little under the quote; an offer not filled yet is left out and collected next time (Exchange.sell).
        const GE = EXCHANGE_AT;
        result.walk = await walkTile(GE, 6, walkMs(GE));
        if (result.walk === "ok" && !danger.flee) {
            const esc = n => String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            // The bank looked at here, at the exchange: what it holds now of each item, not the last look (a player checks before selling).
            if (policy.bank !== false && step.items.some(n => (poss.holds?.(n)?.banked ?? 0) > 0 || step.stockTrip)) {
                const opened = sdk.isBankOpen() ? { success: true } : await actions.openBank({});
                if (opened?.success) {
                    await sdk.waitForTicks(1);
                    const inBank = n => (sdk.getBankItems?.() ?? []).filter(i => String(i?.name ?? "").toLowerCase() === String(n).toLowerCase()).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0); // bank entries carry count (seen live: Mid 5 sold one swordfish a trip, 18 trips)
                    result.withdrew = [];
                    for (const n of step.items) { const c = inBank(n); if (c > 0) { await actions.withdrawItem(new RegExp("^" + esc(n) + "$", "i"), c, { asNote: true }); result.withdrew.push(c + " " + n); } }
                    result.bankSnapshot = remember(possessions({ bankOpen: true, bank: sdk.getBankItems() }), sdk.worldCycle?.());
                } else result.withdrew = "the bank did not open";
                await actions.closeBank();
            }
            const quote = name => { const id = world.itemId(name); const p = id != null ? economy?.acquire?.plan?.(id, name, { coins: 1e9, persona, owned: false }) : null;
                return (p ? [p.route, ...(p.alternatives ?? [])] : []).find(r => r?.via === "ge")?.price ?? null; };
            // Every offer up at once, waited on together (Exchange.sellAll), at its own style's price, never under its floor (Selling).
            const asks = step.asks ?? Object.fromEntries(step.items.map(n => { const q = quote(n); return [n, q ? Selling.ask({ quote: q, value: world.shopValue(world.itemId(n)) ?? 0 }, Selling.style(persona)) : null]; }));
            const all = await Exchange.sellAll({ sdk, actions, items: step.items.map(n => ({ item: n, price: asks[n] ?? null })), waitTicks: step.waitTicks ?? Selling.style(persona).waitTicks, members: membersWorld(), ages: life?.offers, maxAgeMs: Exchange.offerAge(persona) });
            result.sold = all.sold; result.coins = all.coins; result.pending = all.pending;
            result.offers = all.why ? [all.why] : all.results.map(r => r.item + ": " + r.why);
            // An offer the exchange would not take (untradeable, refused) is left out of its stock for a while (Places, as a refused shop sale).
            result.unsold = all.results.filter(r => !r.sold && !r.pending && /no answer|not placed|no price known|carries no/.test(r.why ?? "")).map(r => r.item);
            for (const n of result.unsold) places = Places.note(places, Places.key("sell", 0, 0, n), false, now);
            // An offer left on the Exchange holds its slot: not offered again until a later look (a player waits for it rather than filling every slot with onions).
            for (const r of all.results.filter(r => r.pending)) places = Places.note(places, Places.key("sell", 0, 0, r.item), false, now);
            await actions.closeInterface?.();
        }
    } else if (step.do === "haul-done") {
        // The batch decided without a sale (kept for a skill or a quest, or stored): nothing to click; the life note ends the haul.
        result.haulDone = step.outcome;
    } else if (step.do === "buy" && step.via === "shop") {
        // Nearest keeper of a shop that stocks it; the price is read from the open shop (the player-visible truth) before buying.
        // Only keepers the travel planner reaches with what it has (a shop past a grapple or an unpaid toll is not tried), as for selling.
        const keepers = await byRoute(plan, nearestKeepers(sdk, step.keepers, here, places, now, step.item, policy.wilderness).map(e => ({ ...e, x: e.at.x, y: e.at.y, z: e.at.z })), coinsHeld(sdk));
        result.keepers = keepers.map(k => k.keeper + "@" + k.at.x + "," + k.at.y);
        if (!keepers.length) { result.shop = "no keeper it can reach"; if (step.keepers?.length && Math.max(Math.abs(here.x - 3222), Math.abs(here.y - 3218)) > 120) result.stranded = true; }
        for (const { keeper, at, k } of keepers) {
            result.keeper = keeper;
            ctx.log?.(JSON.stringify({ going: { to: keeper, at: at.x + "," + at.y + "," + (at.z ?? 0), for: "buy " + step.item } }));
            const beforeShop = lastSerial(sdk);
            result.walk = await walkTile({ x: at.x, y: at.y, z: at.z ?? here.z ?? 0 }, 2, walkMs({ x: at.x, y: at.y, z: at.z ?? here.z ?? 0 }));
            const ranged = Places.guildDenial(sdk.getChat?.({ limit: 20 }) ?? [], beforeShop);
            if (ranged) {
                const gate = Places.guildKey(at);
                places = Places.note(places, gate, false, now);
                places[gate] = { ...places[gate], ranged };
                result.supplierDenied = true;
                result.shop = "needs Ranged " + ranged;
                continue;
            }
            if (result.walk !== "ok") { places = Places.keeperPast(Places.note(places, k, false, now), keeper, at, result.walk, now); continue; }
            const opened = await actions.openShop(Activity.exactly(keeper));
            places = Places.keeperSeen(places, keeper, at, opened, now);
            const shop = sdk.getShop();
            const { stock, why: shelf, remember: against } = shelfCheck({ opened: opened?.success, shop, item: step.item });
            // Listed but sold out (others bought it): the same as not stocked here for now; the next keeper is tried.
            // Only what the open shop showed is remembered against it: a shop that did not open (the walk fell short, the run ended)
            // says nothing about its stock (live: bud marked the Lumbridge store "no bucket" with three on the shelf).
            // Not on the open shop's list: out for long (Places.never); sold out restocks (a short memory). Reached but not opened ("I
            // can't reach that!" behind a counter, a keeper that trades only after a quest): that keeper, for this item, is not tried again
            // for a while either (seen live: a bot, Mid 4 and Mid 9 walked back to the same closed keepers).
            if (!stock) {
                result.shop = shelf ?? "did not open";
                if (against) places = against === "never" ? Places.never(places, k, now) : Places.note(places, k, false, now);
                else if (result.walk === "ok") { places = Places.note(places, k, false, now); result.closedKeeper = (result.closedKeeper ?? []).concat(keeper + "@" + at.x + "," + at.y + ": " + String(opened?.message ?? opened?.reason ?? "").slice(0, 50)); }
                if (shop) await actions.closeShop(); continue;
            }
            result.price = stock.price;
            const coins = sdk.getInventory().filter(item => /^coins$/i.test(item.name)).reduce((n, item) => n + (item.amount ?? item.count ?? 0), 0);
            if (coins < stock.price) { result.shop = "cannot afford " + stock.price; await actions.closeShop(); continue; }
            const amount = Math.min(step.amount ?? 1, Math.floor(coins / Math.max(1, stock.price)));
            const { reply: bought, gained } = await Activity.received(sdk, stock.name, () => actions.buyFromShop(stock, amount));
            result.purchased = gained;
            result.bought = gained > 0;
            if (!gained) result.shop = bought?.message ?? "purchase left inventory unchanged";
            else result.shop = "bought " + gained;
            // It was on the shelf: a buy that did not go through (interrupted) is not the shop's fault.
            places = Places.note(places, k, result.bought || sdk.getInventory().length >= 28, now);
            await actions.closeShop();
            if (result.bought) break;
            // Refused for a full bag: every keeper would say the same, so the round ends here.
            if (sdk.getInventory().length >= 28) { result.shop = "no room in the bag"; break; }
        }
    } else if (step.do === "sell") {
        // Sell the catch at the nearest fishing shop, at the price that shop offers.
        const before = coinsHeld(sdk);
        // Five at a time, as a player watches the price: a shop pays less for each one it already holds, so it stops when one pays
        // nothing, keeps the rest and tries the next shop rather than give them away.
        // A step with `amounts` sells only that many (a spare tool: it keeps the one it works with), five at most a click.
        const countOf = name => sdk.getInventory().filter(i => i.name === name).reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0);
        const keep = Selling.keepBack(step, countOf);
        const carriedOf = name => countOf(name) > keep[name];
        const sellSome = async name => { for (let i = 0; i < 6 && carriedOf(name); i++) { const c0 = coinsHeld(sdk); await actions.sellToShop(name, Math.min(5, countOf(name) - keep[name])); if (coinsHeld(sdk) <= c0) break; } };
        const leftToSell = () => Selling.unsold(step, keep, countOf).length > 0;
        const generalStores = (World.clusters(sdk, "generalStoreKeepers", ["keeper"], here) ?? []).filter(a => (policy.wilderness || !WILD(a)) && !Places.unsafeApproach(places, here, a, now) && !Places.avoid(places, Places.key("shop", a.x, a.y, "general"), now));
        const allKeepers = nearestKeepers(sdk, step.keepers, here, places, now, "sell", policy.wilderness);
        const keepers = worthTheWalk(allKeepers, generalStores, here);
        const reachable = await byRoute(plan, keepers.map(e => ({ ...e, x: e.at.x, y: e.at.y, z: e.at.z })), coinsHeld(sdk));
        result.keepers = reachable.map(k => k.keeper + "@" + k.at.x + "," + k.at.y);
        const atKeepers = async list => { for (const { keeper, at, k } of list) {
            result.keeper = keeper;
            ctx.log?.(JSON.stringify({ going: { to: keeper, at: at.x + "," + at.y + "," + (at.z ?? 0), for: "sell " + step.items.join(", ") } }));
            result.walk = await walkTile({ x: at.x, y: at.y, z: at.z ?? here.z ?? 0 }, 2, walkMs({ x: at.x, y: at.y, z: at.z ?? here.z ?? 0 }));
            if (result.walk !== "ok") { places = Places.note(places, k, false, now); continue; }
            const atShop = coinsHeld(sdk);
            const opened = await actions.openShop(Activity.exactly(keeper));
            places = Places.keeperSeen(places, keeper, at, opened, now);
            if (!opened?.success) { places = Places.note(places, k, false, now); continue; }
            for (const name of step.items) await sellSome(name);
            await actions.closeShop();
            const sold = coinsHeld(sdk) > atShop;
            places = Places.note(places, k, sold, now);
            if (!leftToSell()) break;
        } };
        await atKeepers(reachable);
        // Nothing sold at the fishing shops (or logs and ore): any general store buys anything, for less.
        if (leftToSell()) {
            // Nearest by route, so a store behind a toll it cannot pay (Al Kharid's, with fewer than 10 coins) is not chosen.
            // Not one where something attacked it lately (seen live: a bot was driven from the store at 2948,3217 by a Jail guard,
            // level 26, and sold nothing; the area is remembered as dangerous, so the next sale goes to another store).
            const stores = (World.clusters(sdk, "generalStoreKeepers", ["keeper"], here) ?? []).filter(a => (policy.wilderness || !WILD(a)) && !Danger.dangerNear(places, a, Places, now)).filter(a => !Places.unsafeApproach(places, here, a, now) && !Places.avoid(places, Places.key("shop", a.x, a.y, "general"), now)).slice(0, 4)
                .map(a => ({ ...a, d: Math.max(Math.abs(a.x - here.x), Math.abs(a.y - here.y)) }));
            for (const at of (await byRoute(plan, stores, coinsHeld(sdk))).slice(0, 2)) {
                const k = Places.key("shop", at.x, at.y, "general");
                if (Places.avoid(places, k, now)) continue;
                result.keeper = "general store@" + at.x + "," + at.y;
                ctx.log?.(JSON.stringify({ going: { to: "general store", at: at.x + "," + at.y + "," + (at.z ?? 0), for: "sell " + step.items.join(", ") } }));
                result.walk = await walkTile({ x: at.x, y: at.y, z: at.z ?? here.z ?? 0 }, 3, walkMs({ x: at.x, y: at.y, z: at.z ?? here.z ?? 0 }));
                if (result.walk !== "ok") { places = Places.note(places, k, false, now); continue; }
                const atShop = coinsHeld(sdk);
                const opened = await actions.openShop(/shop|store|general|keeper|assistant/i);
                if (!opened?.success) { places = Places.note(places, k, false, now); continue; }
                for (const name of step.items) await sellSome(name);
                await actions.closeShop();
                places = Places.note(places, k, coinsHeld(sdk) > atShop, now);
                if (!leftToSell()) break;
            }
        }
        // Still carried: the shops that stock it further off, which buy what a general store will not.
        if (leftToSell()) {
            const far = await byRoute(plan, furtherKeepers(allKeepers, keepers).map(e => ({ ...e, x: e.at.x, y: e.at.y, z: e.at.z })), coinsHeld(sdk));
            if (far.length) { result.further = far.map(k => k.keeper + "@" + k.at.x + "," + k.at.y); await atKeepers(far); }
        }
        result.earned = coinsHeld(sdk) - before;
        // What no shop it tried would buy is remembered, so it is not carried back to the shops for a while.
        result.unsold = Selling.unsold(step, keep, countOf);
        for (const n of result.unsold) places = Places.note(places, Places.key("sell", 0, 0, n), false, now);
        for (const n of step.items.filter(n => !result.unsold.includes(n))) places = Places.note(places, Places.key("sell", 0, 0, n), true, now);
    } else if (step.do === "bank") {
        // Bank the catch at the nearest bank booth on the map, keeping the tools and coins, and look at the bank while it is open.
        const bank = await toBank({ deposit: !step.look });
        if (bank.opened) {
            // Names as written: "Clue nest (easy)"'s brackets are not a regex group.
            for (const name of step.items) await actions.depositItem(new RegExp("^" + String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i"), step.amounts?.[name] ?? -1);
            await bankCash();
            await sdk.waitForTicks(1);
            if (!bank.box) {
                result.bankSeen = sdk.getBankItems().length;
                result.bankSnapshot = remember(possessions({ bankOpen: true, bank: sdk.getBankItems() }), sdk.worldCycle?.());
            } else result.depositBox = true;
            await actions.closeBank();
        }
    } else if (step.do === "flee") {
        // Leave rather than fight back: to the nearest bank booth on the map (banks are safe), else a few tiles back the way it came.
        // A bank in reach of what attacks it is no refuge (seen live: Hazel, 4 hitpoints, fled to Draynor's bank again and again
        // while a Dark wizard beside it kept casting): run the other way from the attacker, and remember the area as dangerous, so the
        // next flee picks another bank (nearestBank passes over dangerous areas).
        const attacker = Danger.threats({ npcs: sdk.getNearbyNpcs?.({ radius: 15 }) ?? [], me: sdk.getPlayer?.() ?? {} })[0] ?? null;
        if (attacker) places = Places.note(places, Danger.areaKey(here, Places), false, now);
        const bank = await nearestBank(world, plan, here, { places, now, radius: 120, coins: poss.coins.carried });
        // The danger hitting it now outranks one it remembers (seen live: Lapper and Fresh 1, fleeing Draynor's dark wizards, had
        // every flee refused, "danger there (jail guard)", and stood being hit: 86 of Lapper's 87 steps). Where to run: the bank, else away
        // from the attacker by the first way not into a remembered danger (Danger.escapes), and then it runs, refused by nothing (depth 2).
        const remembered = Danger.toAvoid(life?.dangers, { level: Fighting.combatLevel(lvAll), persona, now: Date.now() }).filter(d => !Danger.onRoute([here], [d]));
        const clear = t => !tileBlocked(t) && !Danger.onRoute([t], remembered);
        const ways = attacker ? Danger.escapes(here, attacker, 20) : [{ x: here.x + 12, y: here.y, z: here.z ?? 0 }];
        const tile = bank && !(attacker && Danger.inReachOf(bank, attacker)) && !Danger.onRoute([bank], remembered) ? bank : ways.find(clear) ?? ways[0];
        result.from = attacker ? (attacker.name ?? "an attacker") + (tile === bank ? "" : ", away from it") : null;
        result.walk = await Danger.runFrom({ first: tile, here, attacker, blocked: tileBlocked, walk: t => walkTile(t, 3, 90000, 2) });
        result.safe = !sdk.getPlayer?.()?.inCombat;
    } else if (step.do === "watch") {
        result.watched = await watchScene(60, 20, step.prefer);
        const l = (() => { try { return sdk.location(sdk.self()); } catch { return null; } })();
        result.sceneOver = Boolean(l && l.x < Questing.INSTANCE_X);
        if (step.questName) result.questDone = questDone(step.questName);
    } else if (step.do === "leave-scene") {
        // The way out a player clicks (Exit, Leave): out when it stands back in the world.
        const clicked = await Questing.takeExit({ sdk, actions, exit: step.exit });
        for (let t = 0; t < 10 && sdk.getDialog?.(); t++) { const d = sdk.getDialog(); if (d.options?.length) sdk.clickDialog(Math.max(0, Questing.chooseOption(d.options.map(o => o.text ?? o), ["yes", "leave", "exit"]))); else sdk.continueDialog(); await sdk.waitForTicks(1); }
        await sdk.waitForTicks(2);
        const l = (() => { try { return sdk.location(sdk.self()); } catch { return null; } })();
        result.sceneOver = Questing.leftScene(step, { here: l, locs: sdk.getNearbyLocs?.({ radius: 30 }) ?? [], clicked });
        if (!result.sceneOver) result.left = String(clicked?.message ?? "still in the instance").slice(0, 80);
        if (!result.sceneOver && step.sealed) places = Places.note(places, Places.key("exit", step.exit.x, step.exit.y), false, Date.now());
        if (step.over) places = Places.note(places, Places.key("exit", step.exit.x, step.exit.y), false, Date.now()); // once each, over or not
    } else if (step.do === "recover" && step.from === "death") {
        result.left = await leaveDeathsOffice(sdk, actions);
        result.grave = step.grave;
    } else if (step.do === "recover") {
        // Check, then the free button and the pay button (a confirmation answered Yes), and the pay button again to take what it paid for.
        const payGrave = async () => {
            const free = world.component("gravestone_generic:freebutton"), pay = world.component("gravestone_generic:paybutton");
            if (free == null || pay == null) return "no grave interface in the cache";
            const checked = await actions.interactNpc(/^grave$/i, "Check", { timeoutTicks: 20 });
            const group = pay >>> 16, open = () => sdk.isInterfaceOpen?.(group);
            for (let t = 0; t < 4 && !open(); t++) await sdk.waitForTicks(1);
            if (!open()) return "grave did not open (" + String(checked?.message ?? "").slice(0, 40) + ")";
            const n0 = sdk.getInventory().length;
            sdk.clickComponent(free, 1); await sdk.waitForTicks(1);
            for (let i = 0; i < 2; i++) {
                if (!open()) break;
                sdk.clickComponent(pay, 1); await sdk.waitForTicks(2);
                const d = sdk.getDialog?.(), texts = (d?.options ?? []).map(o => String(o.text ?? o));
                if (texts.length) { const yes = texts.findIndex(t => /^yes/i.test(t)); sdk.clickDialog(yes < 0 ? 0 : yes); await sdk.waitForTicks(2); }
            }
            const said = World.gameSays(sdk, 3).map(m => m.text).join(" / ");
            return sdk.getInventory().length > n0 ? "paid and took " + (sdk.getInventory().length - n0) : "could not pay (" + said.slice(0, 60) + ")";
        };
        // Straight to the gravestone, though it lies where it died (only other dangers on the way are walked round), running.
        result.walk = await walkTile(step.tile, 6, walkMs(step.tile), 0, step.tile);
        // TSPS's grave is an NPC named "Grave" (world/gravestones: Check, Loot), shown only to its owner; Loot takes back what is free.
        const grave = sdk.findNearbyNpc?.(/^grave$/i) ?? sdk.findNearbyLoc?.(/grave/i);
        result.graveSeen = Boolean(grave);
        if (grave) {
            const freed = await Danger.graveRoom({ sdk, actions });
            if (freed) result.madeRoom = freed;
            const before = sdk.getInventory().length;
            const loot = () => grave.index != null ? actions.interactNpc(/^grave$/i, "Loot", { timeoutTicks: 20 }) : actions.interactLoc(/grave/i, "Loot", { timeoutTicks: 20 });
            let looted = await loot();
            for (let t = 0; t < 3 && sdk.getInventory().length === before; t++) await sdk.waitForTicks(1);
            // "I can't reach that!" from a few tiles off (no clear line over a fence): step right beside the grave and click again, each
            // free side in turn, as a player walks round (Danger.besideGrave). Clicking again from the same spot only backs off again.
            if (sdk.getInventory().length === before && /can't reach/i.test(String(looted?.message ?? looted?.reason ?? "")) && grave.x != null) {
                result.beside = [];
                for (const side of Danger.besideGrave(grave, sdk.getPlayer?.() ?? here, tileBlocked).slice(0, 4)) {
                    const w = await actions.walkTo(side.x, side.y, 0, { z: side.z, run: true });
                    if (w?.success === false) continue;
                    result.beside.push(side.x + "," + side.y);
                    looted = await loot();
                    for (let t = 0; t < 3 && sdk.getInventory().length === before; t++) await sdk.waitForTicks(1);
                    if (sdk.getInventory().length > before || !/can't reach/i.test(String(looted?.message ?? looted?.reason ?? ""))) break;
                }
            }
            // Loot takes only the free items; what is worth more waits behind the grave's fee (TSPS world/gravestones: Check opens it, the
            // pay button pays from the bag or the bank, then takes them). A click that took nothing is not a recovery (seen live:
            // LpAlkh 9481 clicked Loot at the Wizards' Tower, took nothing, called it done and walked off without its gear).
            if (sdk.getInventory().length === before && (sdk.findNearbyNpc?.(/^grave$/i) ?? null)) result.paid = await payGrave();
            result.loot = sdk.getInventory().length > before ? "looted " + (sdk.getInventory().length - before) : (looted?.success && !sdk.findNearbyNpc?.(/^grave$/i)) ? "looted" : result.paid ?? looted?.message ?? "could not loot";
        }
        // Done when it took its items or the grave is gone (looted already, or its time ran out); a loot that did not happen (attacked,
        // a full bag) keeps the grave for the next step, within its 14 minutes.
        result.graveDone = !grave || /^looted/.test(String(result.loot ?? ""));
        result.wornAgain = await Danger.wearAgain({ sdk, actions, wear: life?.wear }) ?? result.wornAgain;
        // Its things back where something killed it: off at once, running, to a bank out of that danger, else 20 tiles away from it
        // (the owner's rule, 2026-12-19: run to the stone, take its stuff, run off quickly), rather than stand there for the next step.
        if (/^looted/.test(String(result.loot ?? ""))) {
            let at = here; try { const l = sdk.location(sdk.self()); at = { x: l.x, y: l.y, z: l.z ?? 0 }; } catch {}
            const near = Danger.toAvoid(life?.dangers, { level: Fighting.combatLevel(lvAll), persona, now: Date.now() }).filter(d => Danger.onRoute([at], [d]));
            if (near.length) {
                const bank = await nearestBank(world, plan, at, { places, now, radius: 40, coins: poss.coins.carried });
                const off = bank && !Danger.onRoute([bank], near) ? bank : Danger.awayFrom(at, near[0], near[0].radius + 5);
                const w = await ctx.actions.walkTo(off.x, off.y, 3, { z: off.z ?? at.z ?? 0, run: true });
                result.ranOff = (bank === off ? bank.name ?? "a bank" : off.x + "," + off.y) + (w?.success === false ? " (" + String(w.message ?? "").slice(0, 40) + ")" : "");
            }
        }
    } else if (step.do === "leave") {
        // Out of a teleport-only mine by its portal, judged by where it then stands (Gathering.leaveFirst).
        const from = sdk.getPlayer(), portal = sdk.findNearbyLoc?.(/^portal$/i, { radius: 32 });
        if (portal) { await actions.interactLoc(portal, "Use", { timeoutTicks: 40 }); await sdk.waitForTicks(4); }
        const p = sdk.getPlayer();
        result.left = !portal ? "no portal in view" : Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y)) > 15 ? "out at " + p.x + "," + p.y : "still inside";
    } else if (step.do === "gather") {
        // Walk to the area, then work the nearest tree or rock offering the option until the inventory is full or the session ends.
        const mask = Gathering.toWear(step, sdk.getEquipment?.(), sdk.getInventory());
        if (mask) result.wore = (await actions.equipItem(Activity.exactly(mask)))?.success ? mask : mask + ": not worn";
        result.walk = await walkTile(step.area, 4, walkMs(step.area));
        await routeFailed(step.area, result.walk);
        const targets = "(" + (step.targets ?? [step.target]).map(t => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")";
        // Reached through an NPC (rune essence: a wizard's Teleport, Gathering.placeFor `via`): with none of its rocks in view it asks the
        // NPC, and judges the Teleport by where it then stands (the mine is far from any path). Out again by the mine's portal, below.
        const inView = () => (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).filter(o => new RegExp("^" + targets + "$", "i").test(o.name));
        let through = null;
        if (step.via && !inView().length) {
            const pos = () => { const p = sdk.getPlayer(); return { x: p.x, y: p.y, z: p.z ?? 0 }; };
            const from = pos();
            const who = new RegExp("^(" + step.via.npcs.map(n => String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")$", "i");
            const r = await actions.interactNpc(who, step.via.option, { timeoutTicks: 30 });
            for (let t = 0; t < 20 && !through; t++) { await sdk.waitForTicks(1); const p = pos(); if (Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y)) > 15 || p.z !== from.z) through = from; }
            result.via = through ? step.via.option : "no " + step.via.option + ": " + String(r?.message ?? r?.reason ?? "").slice(0, 60);
        }
        // In the mine the rocks stand in its corners, 16 to 22 tiles from where the Teleport puts it (live playtest 2026-12-20: Aubury's
        // Teleport lands at 2913,4832, the nearest Rune Essence at 2925,4848): the nearest in the mine is its place.
        const rock = through ? sdk.findNearbyLoc?.(new RegExp("^" + targets + "$", "i"), { radius: 32, option: step.option }) : null;
        if (through) result.rock = rock ? rock.x + "," + rock.y : "none in the mine";
        const near = rock ? [rock] : inView();
        result.seen = near.length;
        const before = sdk.getInventory().filter(i => step.products.some(p => Activity.exactly(p).test(i.name))).length;
        // Through a teleport the area (the NPC) is not where the rocks are: the loop stays among them.
        result.gathered = result.cutOff || (step.via && !through && !near.length) ? "no way in" : await gatherLoop({ target: targets, option: step.option, area: rock ? { x: rock.x, y: rock.y, z: rock.z ?? 0 } : step.area, ms: (step.sessionMinutes ?? 10) * 60000, watch: step.watch ?? null, products: step.products ?? [] });
        const got = sdk.getInventory().filter(i => step.products.some(p => Activity.exactly(p).test(i.name))).length - before;
        // Out of a mine it was teleported to, by its portal, as a player leaves it (the bank and every other step are outside).
        if (step.via && (through || near.length)) {
            const portal = sdk.findNearbyLoc?.(/^portal$/i, { radius: 32 });
            if (portal) { await actions.interactLoc(portal, portal.options?.find(o => /^(use|exit|enter)$/i.test(o)) ?? "Use", { timeoutTicks: 40 }); await sdk.waitForTicks(4); result.left = portal.x + "," + portal.y; }
            else result.left = "no portal in view";
        }
        // Leaving for its safety says nothing about the rocks: only a real try is remembered.
        if (!result.fareAsked && !/^left: /.test(String(result.gathered ?? ""))) places = Places.note(places, step.k, got > 0, now);
        // Nothing at all, though the loop works any such tree or rock within 15 tiles: the whole block gave nothing (a guild it may not
        // enter, a mine worked out), so the next site is chosen outside it (seen live: a bot chose the Crafting Guild's silver
        // at 2941,3285 and then 2941,3288, a different 8x8 area of the same block).
        // Watched the whole time (a stall's guard) says nothing about the block: only that stall is noted, above.
        if (got === 0 && !result.fareAsked && !/^(left|watched): /.test(String(result.gathered ?? ""))) places = Places.note(places, Places.cutKey(step.area.x, step.area.y), false, now);
    } else if (step.do === "qh-disarm") {
        const bank = await toBank();
        if (bank.opened) {
            const worn = () => (sdk.getEquipment?.() ?? []).filter(i => i?.id > 0).length;
            if (worn()) { sdk.bankDepositEquipment(); await sdk.waitForTicks(2); }
            for (const name of step.items) await actions.depositItem(Activity.exactly(name), -1);
            await sdk.waitForTicks(1);
            result.disarmed = worn() === 0 && !sdk.getInventory().some(i => step.items.includes(i.name));
            await actions.closeBank();
        }
    } else if (/^qh-/.test(step.do ?? "")) {
        const wornFirst = (sdk.getEquipment?.() ?? []).filter(i => i?.id > 0);
        // A Quest Helper step (Helper.stepFor): go where it points, click what it highlights, answer with its dialogue choices, then ask
        // the helper again; the step moving on is the progress, as a player watches the panel.
        const near = (list, ids, at) => list.filter(e => Helper.showsAs(e, ids)).sort((a, b) => (at ? Math.max(Math.abs(a.x - at.x), Math.abs(a.y - at.y)) - Math.max(Math.abs(b.x - at.x), Math.abs(b.y - at.y)) : (a.distance ?? 0) - (b.distance ?? 0)))[0] ?? null;
        // The panel is open while it talks, as a player's is: it hears the lines, and looks at each message box while it is up.
        ear = Questing.listener({ since: lastSerial(sdk), chat: () => World.gameSays(sdk, 100), look: async () => { if (typeof actions.questHelper === "function") await actions.questHelper(step.quest, { timeoutTicks: 20 }).catch(() => null); } });
        // Gear the step wants worn, before it sets off: a door on the way may ask for it too.
        for (const name of new Set([...(step.wear ?? []), ...Questing.wornWhile(step.why, sdk.getInventory()), ...Questing.wornHere(sdk.location(sdk.self()), sdk.getInventory())])) {
            const on = await actions.equipItem(Activity.exactly(name));
            (result.wore ??= []).push(on?.success ? name : name + ": " + String(on?.message ?? "not put on").slice(0, 60));
        }
        // Under the map with the step on the surface (the Wizards' Tower basement, seen live: "No route from (3104, 9571, 0)"): climb
        // up by the nearest ladder or stairs offering Climb-up first, as a player does; no route is planned out from below.
        if (step.at && step.do !== "qh-sail" && Questing.climbOut(sdk.location(sdk.self()), step.at)) {
            const up = sdk.findNearbyLoc?.(/^(ladder|staircase|stairs)$/i, { radius: 32, option: "Climb-up" });
            if (up) { await actions.interactLoc(up, "Climb-up", { timeoutTicks: 30 }); await sdk.waitForTicks(3); result.climbed = "up " + up.x + "," + up.y; }
            else result.climbed = "no ladder up in view";
        }
        // A follow step starts where the NPC is, not where it is going (seen live: Ruff bots walked to the Cooks' Guild every cycle
        // while their dogs waited at the den); its search below walks to it.
        // Already in view by its ids, in a quest's own copy of a place (whose steps keep the real place's tiles): clicked from here.
        const bitten = await Questing.biteBefore({ sdk, step, edible, loose: n => Inventory.classify(n, invRules) === "product", needed: [...(helperItems?.all?.keys?.() ?? [])] });
        if (bitten) result.ate = bitten;
        const standing = sdk.location(sdk.self());
        const inSight = () => (step.do === "qh-npc" && Boolean(Helper.npcSeen(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step))) || Boolean(step.ids?.length && [...(sdk.getNearbyNpcs?.({ radius: 20 }) ?? []), ...(sdk.getNearbyLocs?.({ radius: 20 }) ?? [])].some(e => Helper.showsAs(e, step.ids)));
        const copied = (standing?.x ?? 0) >= Questing.INSTANCE_X && (step.at?.x ?? 0) < Questing.INSTANCE_X;
        // Over ground somebody watches (Witch's House's garden): from hedge to hedge, not straight across.
        const watched = copied ? null : Sneaking.watchedWay(step, sdk.location(sdk.self()));
        if (watched) {
            if (!watched.inside) result.walk = await walkTile(watched.enter, 0, 180000);
            result.sneaked = await Sneaking.sneak({ sdk, way: watched });
        }
        // Its tile in the copy it stands in (Questing.inCopy): no route is planned in there, the SDK's walk finds the way.
        // Let in by Juna already: she is only asked out again.
        await Questing.collectTears({ sdk, actions, step });
        const brokeOut = await Sneaking.breakJail({ sdk, actions, step, edible });
        const guards = brokeOut ?? (Dream.dreaming(sdk, step) ? "in the dream" : await Sneaking.pastGuards({ sdk, step, edible }));
        if (guards) result.sneaked = guards;
        else if (step.copy && (step.afar || !inSight())) { const w = await Questing.walkThrough({ walk: () => actions.walkTo(step.at.x, step.at.y, Questing.nearInCopy(step, Questing.failsAt(life?.questLog, step)), { z: step.at.z, run: true, timeoutTicks: 100 }).catch(e => ({ success: false, message: String(e?.message ?? e) })), through: (click, redo) => throughDoors(click, redo, { ...step.at, name: "its place" }) }); result.walkNote = String(w?.message ?? "").slice(0, 80); }
        result.round = await Questing.roundFloor({ sdk, step }) ?? undefined;
        if (step.at) result.beam = await Questing.throughBeam({ sdk, actions, at: step.at }) ?? undefined;
        const leftIt = await Questing.enterAgain({ sdk, step, fails: Questing.failsAt(life?.questLog, step), walk: at => walkTile(at, 2, 60000) });
        if (leftIt) result.reentered = leftIt;
        if (!step.copy && !step.lead && step.at && !(watched && result.sneaked !== "caught" && watched.goal === step.at) && !["qh-follow", "qh-sail"].includes(step.do) && !copied) result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000);
        // The way is barred to who does not wear the right thing (Trollheim's rocks, turned back at again and again): on it goes, then on.
        if (typeof result.walk === "string" && result.walk.startsWith("failed")) {
            const heard = World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > chatFrom);
            const told = Questing.toldToWear(heard, sdk.getInventory());
            const out = await Questing.passOut({ sdk, actions, messages: heard });
            let on = Boolean(out);
            if (out) result.passed = out;
            for (const name of told.wear) { const r = await actions.equipItem(Activity.exactly(name)); on ||= Boolean(r?.success); (result.wore ??= []).push(r?.success ? name : name + ": " + String(r?.message ?? "not put on").slice(0, 60)); }
            if (told.bring.length) result.travelItems = told.bring;
            if (on) { refused.forget(); result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000); }
        }
        // On another floor with no route planned: the ladder or stairs in view, then the walk again.
        const floor = Questing.otherFloor(sdk.location(sdk.self()), step.at, result.walk);
        const took = await Questing.takeStairs({ sdk, actions, floor });
        if (took) { result.climbed = took; result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000); }
        // A boulder on the way: off it, then the walk again.
        for (let o = 0; o < 3 && step.at && await clearWay({ sdk, actions, walk: result.walk, tried: triedObstacles, result }); o++) {
            result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000);
        }
        // No way there that the planner knows, and something to cross in view: across it, then the walk again.
        for (let o = 0; o < 3 && step.at && Places.shutOff(result.walk, step.questName); o++) {
            if (!await across(step.at) && !await across(step.at, true)) break;
            refused.forget(); // asked again from the other side
            result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000);
            // Over the wall, the way to another floor may be open now.
            const on = Questing.otherFloor(sdk.location(sdk.self()), step.at, result.walk), down = await Questing.takeStairs({ sdk, actions, floor: on });
            if (down) { result.climbed = down; result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000); }
        }
        // Shut in by jungle: cut a plant at a time toward it, and on.
        for (let o = 0; o < 40; o++) {
            const cut = await Questing.cutThrough({ sdk, at: step.at, walk: result.walk, where: () => sdk.location(sdk.self()), act: async l => {
                await actions.interactLoc(l, (l.options ?? []).find(o => /^chop/i.test(o ?? "")), { timeoutTicks: 30 }); } });
            if (!cut) break;
            result.cut = (result.cut ?? 0) + 1;
            refused.forget();
            result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000);
        }
        if (await Questing.overBridge({ sdk, actions, step, walk: result.walk })) { refused.forget(); result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000); }
        if (await Questing.intoWild({ sdk, actions, step, walk: result.walk })) { refused.forget(); result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000); }
        // Nor that, and what the step is for is close by: the rooms between, door by door.
        const barred = Questing.barredBy({ seen: (sdk.getNearbyLocs?.({ radius: 30 }) ?? []).filter(l => Helper.showsAs(l, step.ids ?? [])), step, here: sdk.location(sdk.self()), walk: result.walk });
        if (barred && await throughMaze({ sdk, actions, target: barred, triedDoors, places, result, talkOn: answer, failed: key => { places = Places.note(places, key, false, Date.now()); } })) result.walk = "ok";
        // No way it can take, and the words say who takes a player there (Client of Kourend: Veos in Port Sarim): asked, then the walk again.
        const ferry = step.at && /^failed/.test(String(result.walk ?? "")) ? Words.carrier(step.why) : null;
        if (ferry) {
            const by = world.npcsNamed([ferry.npc], sdk.location(sdk.self()))?.[0];
            const there = by && Math.max(Math.abs(by.x - step.at.x), Math.abs(by.y - step.at.y)) > 100;
            if (there) await walkTile(by, 4, 180000);
            const from = sdk.location(sdk.self());
            const who = there ? (sdk.getNearbyNpcs?.({ radius: 15 }) ?? []).find(n => n.name === ferry.npc) : null;
            if (who) {
                await actions.interactNpc(who, "Talk-to", { timeoutTicks: 30 });
                await watchScene(40, 12, [...(step.prefer ?? []).filter(p => /take me|travel|sail/.test(p)), "take me", "travel to", "yes"]);
                const now = sdk.location(sdk.self());
                result.ferry = ferry.npc + (Math.max(Math.abs(now.x - from.x), Math.abs(now.y - from.y)) > 100 ? " took it over" : " did not take it: " + (result.said ?? "said nothing"));
                result.walk = await walkTile(step.at, 5, 180000);
            }
        }
        // No way to that one, and others of its kind stand elsewhere: the next of them.
        if (/^failed: No route/.test(String(result.walk ?? "")) && step.ids?.length) {
            const here = sdk.location(sdk.self());
            for (const other of Questing.othersOf({ step, here, sites: World.clusters(sdk, "ids", step.ids.map(String), here) })) {
                const walk = await walkTile(other, 5, 180000);
                if (/^failed/.test(String(walk ?? ""))) continue;
                Object.assign(step, { at: other }); result.walk = walk; result.other = other.x + "," + other.y;
                break;
            }
        }
        // Still none, and the step is an NPC's: near enough to see them is near enough to call to them (Eagles' Peak's chasm).
        if (step.do === "qh-npc" && step.at && !inSight() && /^failed: No route/.test(String(result.walk ?? ""))) {
            for (const reach of [10, 18]) {
                const w = await actions.walkTo(step.at.x, step.at.y, reach, { z: step.at.z ?? 0, run: true, timeoutTicks: 100 }).catch(() => null);
                if (w?.success) { await sdk.waitForTicks(2); result.nearer = reach; break; }
            }
        }
        // No way to its tile: a fare or pass the way asks for is noted, to bring next time (Questing.fareStep, life.travelItems); a
        // target seen from where the walk ended is still clicked, as a player clicks what they see.
        if ((await Questing.wornWay({ sdk, actions, walk: walkTile, message: result.walk }) || await Questing.ownWay({ sdk, actions, questName: step.questName, message: result.walk }))) { result.through = "its quest's own way"; refused.forget(); result.walk = await walkTile(step.at, Questing.nearEnough(step, Questing.failsAt(life?.questLog, step)), 180000); }
        if (typeof result.walk === "string" && result.walk.startsWith("failed")) {
            result.noArms = Questing.barsArms(sdk.getChat?.({ limit: 30 }), chatFrom) || undefined;
            const fare = Places.questWayItems(/needs: (.*)$/.exec(result.walk)?.[1]);
            if (fare) result.travelItems = fare;
            else if (inSight() && !Questing.elsewhere(step, sdk.location(sdk.self()), Questing.failsAt(life?.questLog, step))) { result.walkNote = result.walk; delete result.walk; }
        }
        if (!(typeof result.walk === "string" && result.walk.startsWith("failed"))) {
            // "UNEQUIP ALL COMBAT GEAR and enter the camp": off it comes, here and not on the way (seen live: jailed at the gate every time).
            const off = await Questing.undress({ sdk, actions, step });
            if (off) result.undressed = off.join(", ");
            const tries = Questing.triesOf(life, step.quest);
            const stood = onMap(sdk, sdk.location(sdk.self()));
            const again = async () => { const r = await Questing.orNearer(actions, step.quest, await actions.questHelper?.(step.quest, { timeoutTicks: 20 }).catch(() => null)); return r?.success ? Helper.stepFor(r.result, { questKey: step.quest, questName: step.questName, has: () => true, count: null }) : null; };
            const stepAgain = again; // the NPC block below has an `again` of its own
            // A scene between two lines runs on for a few ticks without a box (Fight Arena's run into the arena takes four): TALK_QUIET.
            const talkOn = async () => {
                result.lines = await watchScene(40, Questing.talkQuiet(Questing.failsAt(life?.questLog, step)), step.prefer ?? [], null, Questing.menuTries(step, tries));
                const grid = await Questing.alignGrid({ sdk });
                if (grid) result.aligned = grid.message;
                const flown = await Questing.flyBalloon({ sdk });
                if (flown) { result.click = flown; await watchScene(20, 10, step.prefer ?? []); }
                const discs = await Questing.workDiscs({ sdk, actions, more: () => Questing.moreDiscs({ sdk, walk: at => actions.walkTo(at.x, at.y, 3, { z: at.z, run: true }), talk: async (from, answers) => { const act = () => actions.interactNpc(from, "Talk-to", { timeoutTicks: 30 }); return Boolean((await throughDoors(await act(), act, from))?.success && (await watchScene(40, 6, answers), true)); } }) });
                if (discs) { result.click = discs; await watchScene(40, 10, step.prefer ?? []); }
                const code = await Questing.enterCode({ sdk, step });
                if (code) { result.typed = "code " + code; await watchScene(20, 4, step.prefer ?? []); }
            };
            const bite = async () => { if (!sdk.getInventory().some(edible)) return false; await actions.eatFood(Fighting.FOOD); return true; };
            const fightMoon = async moon => { result.fought = await Fighting.moonFight({ sdk, actions, ...moon, eat: bite }); if (result.fought === "words") await talkOn(); };
            const dreamt = await Dream.play({ sdk, actions, step, talkOn });
            if (dreamt) result.sneaked = dreamt;
            if (/^qh-(?:loc|use|walk|item)$/.test(step.do)) await Questing.dropWeeds({ sdk, actions, step });
            const tailed = step.do === "qh-follow" && step.unseen ? await Questing.tail({ sdk, ids: step.ids, behind: step.behind, narrow: step.narrow }) : null;
            const led = step.lead ? await Questing.lead({ sdk, to: step.at, talk: async npc => { await actions.interactNpc(npc, "Talk-to", { timeoutTicks: 15 }); await sdk.waitForTicks(2); await talkOn(); } }) : null;
            const offered = await Questing.offerings({ sdk, actions, step });
            if (offered?.lacks) result.travelItems = offered.lacks;
            if (step.lead && !led) result.walk = await walkTile(step.at, 2, 60000);
            if (led) { result.led = led; await sdk.waitForTicks(5); await talkOn(); } else
            if (guards) { if (sdk.getDialog?.()) await talkOn(); }
            else if (offered) { result.target = "the six pillars"; result.click = offered; if (sdk.getDialog?.()) await talkOn(); }
            else if (tailed) { result.followed = tailed; await sdk.waitForTicks(5); await talkOn(); }
            else if (step.do === "qh-follow") {
                // Follow the NPC as a player does: walk after it whenever it is more than three tiles off, until it has stood still for
                // FOLLOW_STILL ticks (where it was going) or a scene or a line opens on the way (watched). A Ruff Situation's dog walks
                // on only while its player is within 10 tiles (TSPS ARuffSituation.Quest.js processRoute).
                const FOLLOW_STILL = 15;
                // Where to look when it is not in view: where it last saw it, where the quest's last step was, then rings around where Quest Helper points (or here).
                const FOLLOW_SEARCH = Helper.followSearch(Helper.followSeenAt(life?.followSeen, step), step.at ?? sdk.location(sdk.self()), step.roam ?? 0, Helper.lastAt(life, step.quest));
                // A time limit on looking, so a lost NPC ends the step ("not in view") and it thinks again, instead of searching for an hour.
                const searchUntil = Date.now() + 240000;
                let still = 0, last = null, walks = 0, seen = 0, looked = 0, moved = false, nudged = 0;
                // A stopped NPC that a click sets going again (A Ruff Situation's dog at the den, after a relog): click it, then follow
                // on in the same step, since it walks only while its player stays near (seen live: bots clicked, left, never followed).
                for (let round = 0; round < 3; round++) {
                for (let t = 0; t < 400 && still < FOLLOW_STILL; t++) {
                    if (sdk.getDialog?.()) { result.lines = await watchScene(40, 4, step.prefer ?? []); break; }
                    const all = sdk.getNearbyNpcs?.({ radius: 20 }) ?? [];
                    const it = Helper.followTarget(all, step.ids, step.why);
                    if (!it && !seen && looked < FOLLOW_SEARCH.length && Date.now() < searchUntil) {
                        // Long enough to get there (a tick a tile, running is two): a walk cut short leaves the bot between spots.
                        const far = s => { const me = sdk.location(sdk.self()); return Math.max(Math.abs(s.x - me.x), Math.abs(s.y - me.y)); };
                        const spot = FOLLOW_SEARCH[looked++];
                        await actions.walkTo(spot.x, spot.y, 3, { z: spot.z, run: true, timeoutTicks: Math.max(25, far(spot)) }).catch(() => null);
                        still = 0; continue;
                    }
                    if (!it) { still += 1; await sdk.waitForTicks(1); continue; }
                    seen += 1;
                    result.followSeen = { x: it.x, y: it.y, z: it.z ?? 0 };
                    const key = it.x + "," + it.y;
                    if (last && key !== last) moved = true;
                    still = key === last ? still + 1 : 0; last = key;
                    const me = sdk.location(sdk.self());
                    if (Math.max(Math.abs(it.x - me.x), Math.abs(it.y - me.y)) > 3) { walks += 1; await actions.walkTo(it.x, it.y, 2, { z: it.z ?? 0, run: true, timeoutTicks: 6 }).catch(() => null); }
                    else await sdk.waitForTicks(1);
                }
                if (!(still >= FOLLOW_STILL && seen && moved === false && !sdk.getDialog?.() && Helper.returnTo(step.why) == null)) break;
                const here = Helper.followTarget(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step.ids, step.why);
                const go = (here?.options ?? []).find(o => !/^(examine|walk|dismiss|shoo)/i.test(o));
                if (!here || !go) break;
                nudged += 1; result.click = await actions.interactNpc(here, go, { timeoutTicks: 30 });
                if (sdk.getDialog?.()) { await talkOn(); break; }
                still = 0; last = null;
                }
                result.followed = { seen, walks, looked, nudged, at: last, stoppedStill: still >= FOLLOW_STILL };
                // It never moved: the step's own fallback, "If she isn't there, return to the guard": talk to the NPC it names there.
                const back = Helper.returnTo(step.why);
                if (!moved && back && !sdk.getDialog?.()) {
                    const who = (sdk.getNearbyNpcs?.({ radius: 20 }) ?? []).find(n => String(n.name ?? "").toLowerCase() === back && (n.options ?? []).some(o => /^talk/i.test(o)));
                    if (who) { result.returned = back; result.click = await actions.interactNpc(who, (who.options ?? []).find(o => /^talk/i.test(o)), { timeoutTicks: 30 }); await talkOn(); }
                    else result.returned = "no " + back + " in view";
                } else if (result.followed.stoppedStill && !sdk.getDialog?.()) {
                    const all = sdk.getNearbyNpcs?.({ radius: 20 }) ?? [];
                    const it = Helper.followTarget(all, step.ids, step.why);
                    const option = (it?.options ?? []).find(o => !/^(examine|walk|dismiss|shoo)/i.test(o));
                    if (it && option) { result.click = await actions.interactNpc(it, option, { timeoutTicks: 30 }); await talkOn(); }
                }
                if (!seen) result.click = { success: false, message: "no NPC " + step.ids.join("/") + " in view to follow" };
            } else if (step.do === "qh-swap") {
                result.click = await Questing.handOver({ sdk, actions, step, talk: talkOn });
            } else if (step.do === "qh-shoot") {
                result.click = await Questing.shootFrom({ sdk, actions, step });
            } else if (step.do === "qh-herd") {
                const it = Helper.npcFor(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step, tries, sdk.getPlayer?.()?.index);
                result.target = it ? it.name + "@" + it.x + "," + it.y : "no NPC " + step.ids.join("/") + " in view";
                if (it) result.click = step.haul ? await Questing.haul({ sdk, actions }) : await Questing.herd({ sdk, actions, npc: it, to: step.to, option: step.option });
            } else if (step.do === "qh-npc" || (step.do === "qh-use" && step.kind === "npc")) {
                result.tookOff = await Questing.offToUse({ sdk, actions, step }) ?? undefined;
                let npc = null;
                // What it is killed for lies there already (a kill the last try did not wait for).
                const lying = step.drops || step.spoils ? await Questing.takeDrop({ sdk, actions, ids: step.drops, spoils: step.spoils, most: 0 }) : null;
                if (lying) result.drop = lying;
                const cat = await Questing.catOut({ sdk, step });
                if (cat) result.catOut = cat;
                const hunt = await Questing.catHunt({ sdk, actions, step, again: stepAgain }) ?? await Questing.pastFires({ sdk, step, edible }) ?? await Questing.smokeOut({ sdk, step, edible });
                if (hunt) result.click = hunt;
                const led = await Questing.talismanHunt({ sdk, text: step.why, walk: (at, near) => walkTile(at, near, 40000) });
                if (led) result.led = led.said;
                // A Moon of Peril hides between its rounds: the fight goes on from wherever it stands in the arena (Fighting.moonFight).
                const moon = Fighting.moonOf(step), moonRound = () => fightMoon(moon);
                if (moon && !(sdk.getNearbyNpcs?.({ radius: 20 }) ?? []).some(n => Helper.showsAs(n, step.ids) && (n.options ?? []).includes("Attack"))) await moonRound();
                for (let t = 0; t < 8 && !npc && !lying && !hunt; t++) { const seen = sdk.getNearbyNpcs?.({ radius: 20 }) ?? []; npc = Helper.npcFor(seen, step, tries, sdk.getPlayer?.()?.index); if (!npc) await sdk.waitForTicks(2); }
                if (!npc && !lying && step.option === "Attack") npc = await Questing.swapWeapon({ sdk, actions, text: step.why });
                if (!npc && !lying && Questing.looksAbout(step, copied)) npc = await Questing.lookRound({ sdk, actions, find: () => Helper.npcFor(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step, tries, sdk.getPlayer?.()?.index) });
                if (!npc && !lying && !hunt) npc = Questing.sameFoe(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step);
                if (!npc && !lying && !hunt && !copied && !step.copy) {
                    const there = await Questing.huntNamed({ sdk, step, shows: Helper.showsAs, names: world.npcKeys?.("names") ?? [], fails: Questing.failsAt(life?.questLog, step), walk: at => walkTile(at, 4, 180000),
                        sites: name => (world.npcsNamed([name], onMap(sdk, sdk.location(sdk.self()))) ?? []).filter(s => !Banks.WILD(s) || Banks.WILD(step.at ?? s)) });
                    if (there) { result.huntAt = there; npc = Helper.npcFor(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step, tries, sdk.getPlayer?.()?.index); }
                }
                if (!npc && !lying && !hunt && !copied && !step.copy) npc = await Questing.seekFoe({ sdk, actions, step, fails: Questing.failsAt(life?.questLog, step), find: () => Helper.npcFor(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step, tries, sdk.getPlayer?.()?.index) });
                // The combat check: one it may engage now, waited for; none, and it goes where else they live (never into the Wilderness unasked).
                const refusedOnes = new Set(), free = () => Questing.freeTarget({ sdk, step, shows: Helper.showsAs, shun: refusedOnes, find: list => Helper.npcFor(list, step, tries, sdk.getPlayer?.()?.index) });
                if (npc && step.do === "qh-npc" && step.option === "Attack" && Helper.showsAs(npc, step.ids)) {
                    const woken = await Questing.rouse({ sdk, actions, step, shows: Helper.showsAs });
                    if (woken) result.woke = woken.name;
                    const name = npc.name, got = woken ? { npc: woken, taken: false } : await free();
                    npc = got.npc;
                    if (!npc && got.taken && !copied && !step.copy && !step.guards) {
                        const sites = (world.npcsNamed([name], onMap(sdk, sdk.location(sdk.self()))) ?? []).filter(s => !Banks.WILD(s) || Banks.WILD(step.at ?? s));
                        const there = await Questing.huntElsewhere({ sdk, step, shows: Helper.showsAs, sites, walk: at => walkTile(at, 4, 180000) });
                        if (there) { result.huntAt = there; npc = (await free()).npc; }
                    }
                    if (!npc && got.taken) result.qhTaken = "every " + name + " is somebody else's fight";
                }
                result.target = result.qhTaken && !npc ? result.qhTaken : hunt ? hunt.message : lying ? "picked up " + lying : npc ? npc.name + "@" + npc.x + "," + npc.y : "no NPC " + step.ids.join("/") + " in view";
                // The NPC again after a walk or a door (it may have stepped): the same one by its index, else as found before.
                const again = () => (sdk.getNearbyNpcs?.({ radius: 20 }) ?? []).find(n => n.index === npc.index) ?? npc;
                // Only an option the NPC shows, by the step's words: a shop to buy from, a fight, else a talk (Helper.npcOption).
                const wantOption = npc && step.option ? Helper.npcOption(step.option, npc.options, step.why ?? step.helper?.text ?? "", step.prefer) : null;
                const cured = npc && step.do === "qh-npc" ? await Questing.cureFirst({ sdk, actions, npc, option: wantOption }) : null;
                if (cured) result.cured = cured;
                if (npc) await Questing.stockBandages({ sdk, actions, text: step.why, talkOn });
                if (npc && /^push$/i.test(wantOption ?? "")) result.pushes = await Questing.standToPush({ sdk, actions, npc, text: step.why });
                if (npc && step.rob) { result.click = await Questing.rob({ sdk, actions, npc, step, talkOn }); await sdk.waitForTicks(4); }
                else if (npc && step.do === "qh-use") result.click = await Questing.giveEach({ sdk, step, give: () => Questing.clickAndTalk({ sdk, act: () => actions.useItemOnNpc(Activity.exactly(step.item), again()), through: throughDoors, target: npc, talkOn }) });
                else if (npc && step.do === "qh-npc" && Questing.spellFor(step.why)) { result.click = await Questing.castAt({ sdk, actions, npc, text: step.why, talkOn }); await talkOn(); }
                else if (npc && wantOption === "Recover-boat") { const by = await Questing.recoverBoat({ sdk, actions }); result.click = { success: Boolean(by), message: by ? "boat brought by " + by : "the boat was not brought" }; }
                else if (npc && wantOption === "Trade") {
                    // The words say what to buy ("Purchase a bucket from the Lumbridge General Store"): the stock named in them.
                    if (Words.talkFirst(step.why) && (npc.options ?? []).some(o => /^talk-to$/i.test(o))) { await actions.interactNpc(npc, "Talk-to", { timeoutTicks: 30 }); await talkOn(); }
                    result.click = await actions.openShop(again());
                    // Every one it names and does not hold yet (Ali Morrisane's headpiece and fake beard).
                    const lacks = i => Words.toBuy(step.helper?.text, i.name) - sdk.getInventory().filter(h => h.name === i.name).reduce((n, h) => n + (h.count ?? 1), 0);
                    const stock = (sdk.getShop?.()?.items ?? []).filter(i => i.count > 0 && lacks(i) > 0);
                    const bought = [];
                    for (const i of stock.slice(0, 5)) bought.push((await actions.buyFromShop(i, lacks(i)))?.success ? i.name : "could not buy " + i.name);
                    result.bought = bought.join(", ") || "nothing in the words on the shelf";
                    await actions.closeShop?.();
                } else if (npc) {
                    // Only an option the NPC shows: the step's, else Talk-to when the step is a talk; never a click it does not offer.
                    const option = wantOption;
                    if (!option) result.click = await behindDoor({ npc, wanted: step.option, openBarrier });
                    else if (/^attack$/i.test(option)) {
                        // The weapon its words pair with a creature in view: wielded, and that creature is the one fought.
                        const blade = Words.fightsWith(step.why, sdk.getInventory());
                        if (blade) result.wielded = blade.name + ((await actions.equipItem(Activity.exactly(blade.name)))?.success ? "" : ": not wielded");
                        const drawn = await Questing.takeUpArms({ sdk, actions, text: step.why, worth: i => { const d = world?.item?.(i.id); return d?.equipSlot === Gear.SLOT.weapon ? Gear.score(d, "melee") : 0; }, needs: step.keep, foe: npc.name });
                        if (drawn) result.wielded = drawn;
                        await Questing.fitWeapon({ sdk, actions, text: step.why });
                        const fits = await Questing.fitStyle({ sdk, actions, text: moon ? "Only damage it with the " + moon.style + " attack style" : step.why, bonuses: i => world?.item?.(i.id)?.bonuses, worth: i => { const d = world?.item?.(i.id); return d?.equipSlot === Gear.SLOT.weapon ? Gear.score(d, "melee") : 0; } });
                        if (fits) result.wielded = fits;
                        const fit = Words.matchUp(step.why, [...sdk.getInventory(), ...(sdk.getEquipment?.() ?? [])].map(i => i.name), sdk.getNearbyNpcs?.({ radius: 20 }) ?? []);
                        if (fit) { npc = fit.npc; result.target = npc.name + "@" + npc.x + "," + npc.y; if (sdk.getInventory().some(i => i.name === fit.item)) await actions.equipItem(Activity.exactly(fit.item)); }
                        const blasts = await Questing.fourBlasts({ sdk, actions, npc, text: step.why, eat: bite });
                        if (blasts) result.blasts = blasts.join(", ") || "none landed";
                        if (await Questing.strikeSpecial({ sdk, actions, text: step.why })) result.special = true;
                        const attack = () => {
                            const fresh = sdk.getNearbyNpcs({ radius: 20 }).find(n => n.index === npc.index && n.id === npc.id && n.name === npc.name);
                            const since = lastSerial(sdk);
                            return fresh && Fighting.attackable(sdk, [fresh])
                                ? Fighting.openWith({ sdk, foe: fresh, most: Questing.fedBy(step.why) ? 4 : Fighting.firstWait(step), refused: () => refusedFight(sdk, since), click: n => actions.interactNpc(fresh, option, { timeoutTicks: n }) })
                                : { success: false, reason: "cant_reach" };
                        };
                        result.click = await throughDoors(await attack(), attack, npc);
                        // Somebody was quicker: another one it may engage, not the same again.
                        for (let n = 0; n < 3 && !fit && Questing.TAKEN.test(String(result.click?.message ?? "")); n++) {
                            refusedOnes.add(npc.index);
                            const next = (await free()).npc;
                            if (!next) { result.qhTaken = "every " + npc.name + " is somebody else's fight"; break; }
                            npc = next; result.target = npc.name + "@" + npc.x + "," + npc.y;
                            result.click = await throughDoors(await attack(), attack, npc);
                        }
                    }
                    if (!option) { /* nothing to click */ }
                    else if (moon && option === "Attack") await moonRound();
                    else if (option === "Attack" && (result.fought = await Questing.castOut({ sdk, actions, text: step.why, bonuses: i => world?.item?.(i.id)?.bonuses, eat: bite }))) { /* fought with magic alone */ }
                    else if (option === "Attack") {
                        const dodge = {}, tend = Questing.friendKeeper({ sdk, actions, text: step.why, talkOn }),
                            finish = Questing.finisher({ sdk, actions, index: npc.index }),
                            clear = Fighting.clearOf({ sdk, step }),
                            back = Fighting.standsBy(step) ? async () => false : Questing.keepOff({ sdk, text: step.why }),
                            hands = Fighting.pursued({ sdk, actions, step });
                        result.fought = await Questing.fightOut({ sdk, index: npc.index, adds: Questing.summonedBy(step), long: Fighting.watchFor(step), fed: () => sdk.getInventory().some(edible),
                            flee: async () => (await clear?.()) || (await finish()) || (await tend()),
                            sidestep: async n => (await hands()) || (await back(n, sizeOf(world, n))) || Fighting.sidestep({ sdk, seen: n, size: sizeOf(world, n), state: dodge }),
                            again: n => actions.attack(n, { timeoutTicks: 5 }), strike: Questing.otherStyle({ sdk, actions }) });
                        if (dodge.dodged) result.dodged = dodge.dodged;
                        if (result.fought === "words") await talkOn();
                        result.drop = await Questing.takeDrop({ sdk, actions, ids: step.drops, spoils: step.spoils });
                    }
                    else await Questing.holdFire({ sdk, npc, option, danger, act: async () => {
                        if (!Questing.onIt({ sdk, npc, step })) result.click = await throughDoors(await actions.interactNpc(npc, option, { timeoutTicks: 30 }), () => actions.interactNpc(again(), option, { timeoutTicks: 30 }), npc);
                        const other = await Questing.orNamesake({ click: result.click, npc, npcs: sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], option, here: sdk.location(sdk.self()), act: n => actions.interactNpc(n, option, { timeoutTicks: 30 }) });
                        if (other.npc !== npc) { npc = other.npc; result.click = other.click; result.target = npc.name + "@" + npc.x + "," + npc.y; }
                        if (option === "Glider") result.flown = await Questing.pickPlace({ sdk, text: step.why });
                        await talkOn();
                        if (await Questing.sayNumber({ sdk, text: step.why }) != null) await talkOn();
                        result.dice = await Questing.playDice({ sdk, text: step.why, talkOn });
                        result.agreed = await Questing.onceAgreed({ sdk, actions, text: step.why }) ?? undefined;
                        const fight = await Questing.fightBack({ sdk, actions, npc, step });
                        if (fight) { result.click = fight; await talkOn(); }
                        // As many as the words say: the helper moves on after the first, and the later ones are needed (Big Chompy's toads).
                        for (let n = 0; n < 6 && result.click?.success && Words.stillToMake(step.why, sdk.getInventory()) > 0; n++) {
                            const next = near(sdk.getNearbyNpcs?.({ radius: 20 }) ?? [], step.ids);
                            if (!next || !(await actions.interactNpc(next, option, { timeoutTicks: 30 }))?.success) break;
                            await talkOn(); result.more = (result.more ?? 0) + 1;
                        }
                    } });
                    const dirty = Questing.toClean(result.said, sdk.getInventory());
                    if (dirty) { sdk.useItem(dirty.slot, "Clean"); await sdk.waitForTicks(2); result.cleaned = dirty.name; }
                }
            } else if (step.do === "qh-loc" || step.do === "qh-use") {
                result.tookOff = await Questing.offToUse({ sdk, actions, step }) ?? undefined;
                const wrong = await Questing.dropWrong({ sdk, actions, text: step.why });
                if (wrong) result.droppedWrong = wrong;
                const bridged = await Questing.crossBridge({ sdk, actions, step });
                const cast = bridged ?? await Questing.dialRings({ sdk, actions, text: step.why }) ?? await Questing.castStep({ sdk, actions, text: step.why }) ?? await Questing.trialOrder({ sdk, actions, step }) ?? await Questing.workStill({ sdk, actions, step }) ?? await Questing.layMap({ sdk, actions, step }) ?? await Questing.forge({ sdk, text: step.why });
                if (cast) { result.click = cast; result.target = cast.message; }
                const walked = cast ? null : await Questing.toPlaced({ sdk, actions, step, shows: Helper.showsAs, tries, real: t => onMap(sdk, t) });
                if (walked) result.walked = walked;
                let loc = null;
                for (let t = 0; t < 4 && !loc && !cast; t++) { const seen = sdk.getNearbyLocs?.({ radius: 20 }) ?? [];
                    const first = Helper.onSpot(seen, near(seen, step.ids, step.at), step.at);
                    // Several alike round where it points (bushes, crates): another of them each try.
                    const alike = Helper.alikes(seen, first, step);
                    loc = Helper.saidInstead(seen, first, step.text ?? step.why, step.at, Questing.sows(step) ? 0 : tries) ?? (walked ? first : null) ?? Helper.nthOf(alike, tries) ?? Helper.named(seen, step.text ?? step.why, step.at, 6) ?? Helper.standingAt(seen, step.text ?? step.why, step.at) ?? Helper.upThere(seen, step.text ?? step.why, step.at) ?? Helper.openedAt(seen, step.at) ?? (t === 3 ? Helper.byVerb(seen, step.text ?? step.why) : null); if (!loc) await sdk.waitForTicks(1); }
                if (!cast) result.target = loc ? (loc.name ?? loc.id) + "@" + loc.x + "," + loc.y : "no object " + step.ids.join("/") + " in view (sees " + ([...new Set((sdk.getNearbyLocs?.({ radius: 6 }) ?? []).sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0)).map(l => (l.name ?? "?") + " " + l.id))].slice(0, 5).join(", ") || "nothing") + ")";
                result.ashore = await Questing.ashore({ sdk, actions, loc }) ?? undefined;
                const away = loc ? Words.absent(step.why) : null;
                if (away) result.waitedOut = await Questing.waitGone({ sdk, name: away, loc });
                const uses = step.do === "qh-use" && !Helper.onTheWay(step.why, loc);
                const hooked = await Questing.armGrapple({ sdk, actions, loc });
                if (hooked?.wore.length) result.wore = hooked.wore;
                if (hooked?.bring.length) result.travelItems = hooked.bring;
                const glimpse = () => Questing.glimpse({ step, ask: () => actions.questHelper(step.quest, { timeoutTicks: 6, radius: Questing.scene(sdk.location(sdk.self())), events: ear.events() }) });
                const ready = uses ? await Questing.makeReady({ sdk, actions, text: step.why }) : null;
                if (ready) result.ready = ready.name;
                const lit = step.itemId == null ? null : sdk.getInventory().find(i => i.id === step.itemId) ?? null;
                const look = uses && loc ? Questing.searchFirst(loc.options, tries) : null;
                if (look) { await actions.interactLoc(loc, look, { timeoutTicks: 25 }); await talkOn(); result.searched = look; }
                const before = Math.max(0, ...(sdk.getChat?.({ limit: 1 }) ?? []).map(m => m.serial ?? 0));
                if (loc && uses) result.click = await Questing.clickAndTalk({ sdk, act: async () => { const put = await Questing.walkedTo({ sdk, actions, act: () => actions.useItemOnLoc(ready ?? lit ?? Activity.exactly(step.item), loc, { timeoutTicks: 25 }) }); await glimpse(); return put; }, through: throughDoors, target: loc, talkOn });
                const own = loc && uses ? await Questing.ownOption({ step, loc, messages: World.gameSays(sdk, 20).filter(m => (m.serial ?? 0) > before),
                    act: o => Questing.clickAndTalk({ sdk, act: () => Questing.walkedTo({ sdk, actions, act: () => actions.interactLoc(loc, o, { timeoutTicks: 25 }) }), through: throughDoors, target: loc, talkOn }) }) : null;
                if (own) { result.click = own.click; result.option = own.option; }
                if (loc && uses) result.then = await Questing.secondUse({ sdk, actions, text: step.why, talkOn });
                else if (loc) {
                    // The option the words ask for; none, with an item highlighted for it: that item is used on it ("Put garlic in the pipes").
                    const side = sdk.location(sdk.self()), z0 = side?.z ?? 0;
                    const asked = Questing.sameWay(life?.questLog, step, loc.options ?? []) ?? Helper.optionFor(step.text ?? step.why, loc.options ?? [], { strict: true });
                    const tool = Words.usesOn({ asked, use: step.use, options: loc.options ?? [], tries }) ? Helper.litItem(sdk.getInventory(), step.use) : null;
                    const option = tool ? null : asked ?? Helper.optionFor(step.text ?? step.why, loc.options ?? []);
                    result.option = tool ? "use " + tool.name : option;
                    await Questing.lineUp({ sdk, loc, option });
                    if (tool) loc = await Questing.weedFirst({ sdk, actions, loc, tool });
                    if (tool) { const use = () => Questing.walkedTo({ sdk, actions, act: () => actions.useItemOnLoc(tool, loc, { timeoutTicks: 25 }), loc, uses: tool.id }); result.click = await throughDoors(await use(), use, loc); await talkOn(); }
                    else if ((result.click = await Questing.buildOn({ sdk, actions, loc, option, step }))) await talkOn();
                    else if (option) { const go = () => Questing.walkedTo({ sdk, actions, act: () => actions.interactLoc(loc, option, { timeoutTicks: 30 }), loc }); const sinceClick = Math.max(0, ...(sdk.getChat?.({ limit: 1 }) ?? []).map(m => m.serial ?? 0)), told = (since = sinceClick) => World.gameSays(sdk, 20).filter(m => (m.serial ?? 0) > since);
                        result.click = await throughDoors(await go(), go, loc);
                        ({ loc, click: result.click } = await Questing.orAnother({ click: result.click, loc, option, here: sdk.location(sdk.self()), alike: Helper.alikes(sdk.getNearbyLocs?.({ radius: 20 }) ?? [], loc, step), act: l => { loc = l; return go(); } }));
                        await sdk.waitForTicks(2); result.chose = await Questing.fromMenu({ sdk, actions, text: step.why }); await talkOn(); await glimpse();
                        result.closer = await Questing.getCloser({ sdk, actions, step, messages: told, act: async () => { result.click = await go(); await sdk.waitForTicks(2); await talkOn(); } });
                        const room = await Questing.dropSurplus({ sdk, text: step.why, messages: told() });
                        if (room) { result.option += ", dropped " + room; result.click = await go(); await sdk.waitForTicks(2); await talkOn(); }
                        const boat = await Questing.recoverBoat({ sdk, actions, messages: told() });
                        if (boat) { result.option += ", brought by " + boat; result.click = await go(); await sdk.waitForTicks(2); await talkOn(); }
                        const unlocked = await Questing.pickLock({ sdk, actions, loc, messages: told() });
                        if (unlocked) { result.option += ", picked"; result.click = await actions.interactLoc(unlocked, Helper.optionFor(step.text ?? step.why, unlocked.options ?? []) ?? unlocked.options[0], { timeoutTicks: 30 }); await sdk.waitForTicks(2); await talkOn(); }
                        const with_ = await Questing.useNeeded({ sdk, actions, loc, messages: told() });
                        if (with_) { result.option += ", used " + with_; await sdk.waitForTicks(3); await talkOn(); }
                        let other = sinceClick;
                        result.others = await Questing.otherThan({ sdk, step, loc, messages: told(), told: () => told(other), act: async l => {
                            other = Math.max(sinceClick, ...told().map(m => m.serial ?? 0));
                            await actions.interactLoc(l, Helper.optionFor(step.text ?? step.why, l.options ?? []) ?? l.options?.find(Boolean), { timeoutTicks: 30 }); await sdk.waitForTicks(2); await talkOn(); } });
                        result.round = await Questing.searchRound({ sdk, step, loc, messages: told(), sites: names => world.sitesNamed(names, onMap(sdk, sdk.location(sdk.self())), 60), walk: s => walkTile({ x: s.x, y: s.y, z: s.z ?? 0 }, 2, 60000),
                            act: async (l, verb) => { await actions.interactLoc(l, verb, { timeoutTicks: 30 }); await sdk.waitForTicks(2); await talkOn(); } });
                        result.floorsRound = await Questing.searchFloors({ sdk, actions, step, loc, act: async l => { await actions.interactLoc(l, "Search", { timeoutTicks: 30 }); await sdk.waitForTicks(2); await talkOn(); },
                            leads: (l, floor) => { const at = onMap(sdk, l), to = (at.z ?? l.z ?? 0) + (floor === "Climb-up" ? 1 : -1); return (world.sitesNamed([l.name], at, 40, { anyFloor: true }) ?? []).some(s => (s.z ?? 0) === to && Math.max(Math.abs(s.x - at.x), Math.abs(s.y - at.y)) <= 2); } });
                        result.dropped = await Questing.dropSpares({ sdk, step, made: life?.questLog?.[step.quest]?.made, messages: [...told(), { text: result.said }], stranded: tries >= 2 || Questing.bankless(life?.questLog?.[step.quest]) });
                        if (result.click?.success) result.inside = await Questing.stepInside({ sdk, loc }) ?? undefined;
                        if (result.click?.success) result.worked = await Questing.workAt({ sdk, step, again }); if (result.click?.success) result.over = await Questing.overAgain({ step, again, act: async () => { await go(); await sdk.waitForTicks(2); await talkOn(); } });
                        if (result.click?.success) result.each = await Questing.eachOnce({ sdk, step, again, first: loc, act: async l => { await actions.interactLoc(l, option, { timeoutTicks: 30 }); await sdk.waitForTicks(3); await talkOn(); } });
                        // "Investigate the stairs, then climb them": the second click on it, once the first is done.
                        const after = result.click?.success && !Words.thenRead(step.why) ? Words.thenOption(step.text ?? step.why, loc.options ?? [], option) : null;
                        if (after) { const on = () => Questing.walkedTo({ sdk, actions, act: () => actions.interactLoc(loc, after, { timeoutTicks: 30 }) }); result.option += ", " + after; result.click = await throughDoors(await on(), on, loc); await sdk.waitForTicks(2); await talkOn(); } }
                    if (loc) result.steppedOn = await Questing.stepOnto({ sdk, loc, text: step.why, option: result.option }) ?? undefined;
                    // What the quest gave for it, a kind at a time ("How many would you like to add?": All).
                    for (const item of Words.toLoad(step.why, life?.questLog?.[step.quest]?.made, sdk.getInventory())) {
                        const put = await actions.useItemOnLoc(item, loc, { timeoutTicks: 25 });
                        (result.loaded ??= []).push(item.name + (put?.success === false ? ": " + String(put.message ?? "").slice(0, 40) : ""));
                        await watchScene(40, Questing.TALK_QUIET, ["all"]);
                    }
                    const term = result.click?.success ? await Questing.typeWords({ sdk, step }) : null;
                    if (term) { result.typed = term; await talkOn(); }
                    const coded = await Questing.padCode({ sdk, step });
                    if (coded != null) { result.click = { success: true, message: "entered " + coded }; result.target = result.click.message; await talkOn(); }
                    // The lock its click opened, when the words give its password.
                    const lock = Words.lockWord(step.why) ? await Questing.turnLock({ sdk, text: step.why }) : null;
                    if (lock) { result.click = lock; result.target = lock.message; }
                    const picked = await Questing.pickPins({ sdk }) ?? await Questing.pickRunes({ sdk });
                    if (picked) { result.click = picked; result.target = picked.message; await talkOn(); }
                    result.pressed = await Questing.pressButton({ sdk, text: step.why });
                    if (result.pressed) await watchScene(40, Questing.TALK_QUIET, step.prefer ?? []);
                    result.row = await Questing.pickRow({ sdk, text: step.why });
                    if (result.row) await talkOn();
                    result.fromLocker = await Questing.fromLocker({ sdk, text: step.why });
                    result.slid = /\bpuzzle\b/i.test(step.why ?? "") ? await Slider.play({ sdk }) : null;
                    if (result.slid) await watchScene(40, Questing.TALK_QUIET, step.prefer ?? []);
                    result.scanned = await Questing.scanWith({ sdk, text: step.why });
                    if (result.scanned) await watchScene(40, Questing.TALK_QUIET, step.prefer ?? []);
                    result.floors = [z0, sdk.location(sdk.self())?.z ?? 0];
                    result.through = Questing.wentThrough({ step, loc, from: side, to: sdk.location(sdk.self()) }) ?? undefined;
                    // "..., then read it": what it was sent to find, now in the bag.
                    if (Words.thenRead(step.why)) {
                        const book = sdk.getInventory().filter(i => (i.options ?? []).some(o => /^read$/i.test(o ?? ""))).find(i => Words.mention(step.why, i.name) >= 0 || !inv.some(b => b.id === i.id));
                        if (book) { sdk.useItem(book.slot, "Read"); await sdk.waitForTicks(2); await talkOn(); result.read = book.name; }
                    }
                }
            } else if (step.do === "qh-take") {
                // Taken on an earlier try: only the reading is left.
                result.read = await Questing.readTaken({ sdk, text: step.why, ids: step.ids, talkOn });
                const item = result.read ? null : await Questing.groundItem({ sdk, find: list => near(list, step.ids, step.at) });
                result.target = result.read ? "read " + result.read : item ? item.name + "@" + item.x + "," + item.y : "no item " + step.ids.join("/") + " on the ground";
                result.ate = await Questing.biteForRoom({ sdk, item, edible, loose: n => Inventory.classify(n, invRules) === "product", keep: [...(step.keep ?? []), ...(helperItems?.all?.keys?.() ?? [])], cheap: true });
                // Through a door in the way, as any other click (Ernest the Chicken's poison: "I can't reach that!" until held, seen live).
                if (item) result.click = await Questing.lookAt({ sdk, item, text: step.helper?.text ?? step.why, talkOn }) ?? await Questing.clickAndTalk({ sdk, act: () => actions.pickupItem(item, { timeoutTicks: 20 }), through: throughDoors, target: item, talkOn, gets: [item.id] });
                if (item) result.read = await Questing.readTaken({ sdk, text: step.why, ids: step.ids, talkOn });
            } else if (step.do === "qh-watch") {
                const put = await Questing.baitAgain({ sdk, text: step.why, made: life?.questLog?.[step.quest]?.made });
                if (put) result.bait = put;
                result.lines = await watchScene(60, 20, step.prefer ?? []);
            } else if (step.do === "qh-walk" && (result.shelves = await Questing.searchShelves({ sdk, actions, step, tries, talkOn, sites: () => world.sites("Bookshelf", step.at, 1000, { anyFloor: true }) ?? [] }) ?? undefined)) {
                result.target = result.shelves;
            } else if (step.do === "qh-walk" && (result.click = await Questing.castStep({ sdk, actions, text: step.why }) ?? await Questing.useOnLying({ sdk, text: step.why }) ?? await Questing.locateHere({ sdk, step }) ?? undefined)) {
                result.target = result.click.message;
                await talkOn();
            } else if (["qh-combine", "qh-item", "qh-widget", "qh-words", "qh-emote", "qh-sail"].includes(step.do) || (step.do === "qh-walk" && Words.inView(step.why, { npcs: sdk.getNearbyNpcs?.({ radius: 12 }) ?? [], locs: sdk.getNearbyLocs?.({ radius: 12 }) ?? [], ground: sdk.getGroundItems?.({ radius: 12 }) ?? [] }))) {
                await playWords({ sdk, actions, step, result, through: throughDoors, talkOn, again, worked: life?.questLog?.[step.quest]?.worked, grid: life?.questLog?.[step.quest]?.grid, world, tries, edible, dock: Questing.boatPlanks({ ports: OWN_BOATS.filter(id => (sdk.getVarbit?.(id) ?? 0) > 0).map(id => sdk.getVarbit(id + BOAT_PORT)), here: onMap(sdk, sdk.location(sdk.self())), first: sdk.sailingDock?.() ?? null, planks: at => world.sites("Gangplank", at, 8) ?? [] }), recover: messages => Questing.recoverBoat({ sdk, actions, messages }), walk: (at, near, ms = 60000) => walkTile(at, near, ms), hunting: (session.symbol ??= {}) });
            }
            const met = result.click?.success ? await Fighting.moonMet({ sdk, step }) : null;
            if (met) await fightMoon(met);
            if (result.click?.success && result.lines) result.rode = await Questing.rideOut({ sdk, text: step.why });
            result.jumped = Danger.died(World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > stepSince)) ? null : Questing.jumpedTo(stood, onMap(sdk, sdk.location(sdk.self())));
            if (result.jumped) result.stood = stood;
            else if (/^qh-(loc|use)$/.test(step.do)) result.hopped = await Questing.hoppedTo({ plan, from: stood, to: sdk.location(sdk.self()) }) ?? undefined;
            result.noArms = Questing.barsArms(sdk.getChat?.({ limit: 30 }), chatFrom) || undefined;
            if (result.click && result.click.success === false) result.qhWhy = String(result.click.message ?? result.click.reason ?? "").slice(0, 100);
        }
        const crate = await Questing.takeCargo({ sdk, step });
        if (crate) { result.click = crate; await sdk.waitForTicks(2); }
        const tiles = await Questing.turnTiles({ sdk });
        if (tiles) { result.click = tiles; result.target = "the door's tiles"; }
        const lock = await Questing.starLock({ sdk });
        if (lock) { result.click = lock; result.target = lock.message; }
        const egg = await Questing.mendEgg({ sdk });
        if (egg) { result.click = egg; result.target = egg.message; await answer(); }
        const goblin = await Questing.becomeGoblin({ sdk });
        if (goblin) { result.click = goblin; result.target = goblin.message; }
        // A won game is one of the four Robin's signature takes; a lost one is played again.
        const cards = await Questing.playRunedraw({ sdk });
        if (cards) { result.click = cards; result.target = cards.message; }
        const page = await Questing.pastePage({ sdk });
        if (page) { result.click = page; result.target = "the torn page"; }
        const tears = await Questing.collectTears({ sdk, actions, step });
        if (tears) { result.click = tears; result.target = tears.message; }
        const water = await Questing.waterTree({ sdk, actions, step, walk: (at, near) => walkTile(at, near, 60000) });
        if (water) { result.click = water; result.target = water.message; }
        const riddle = await Questing.roseRiddles({ sdk, actions, step, walk: (at, near) => walkTile(at, near, 60000) });
        if (riddle) { result.click = riddle; result.target = riddle.message; }
        const armour = await Questing.gearCyrisus({ sdk, actions });
        if (armour) { result.click = armour; result.target = "Cyrisus's bank"; }
        const safe = await Questing.dialSafe({ sdk, step });
        if (safe) { result.click = safe; result.target = safe.message; }
        const picks = await Questing.pickTumblers({ sdk, step });
        if (picks) { result.click = picks; result.target = picks.message; }
        const trek = await Questing.pickRoute({ sdk, step });
        if (trek) { result.click = trek; result.target = trek.message; }
        const kept = await Questing.takeBack({ sdk, edible: i => Food.edible(i, world.itemId) });
        if (kept) { result.click = kept; result.target = kept.message; result.said = [result.said ?? [], kept.message].flat(); }
        // Asked again: the step it shows now. A finished quest, or another step, is progress.
        const after = typeof actions.questHelper === "function" ? await Questing.orNearer(actions, step.quest, await actions.questHelper(step.quest, { timeoutTicks: 60, radius: Questing.scene(sdk.location(sdk.self())), events: ear.events() }).catch(() => null), { events: ear.events() }) : null;
        const on = after?.success ? Helper.movedOn(step, after.result, { questKey: step.quest, questName: step.questName }, result.target) : null;
        result.questDone = Boolean(on?.done);
        const health = () => { const me = sdk.getPlayer?.() ?? {}; return (me.hitpoints ?? maxHp) / maxHp; };
        if (danger.flee && after?.success && Questing.fightNext({ result: after.result, attacker: danger.flee, hp: health(), food: sdk.getInventory().filter(edible).length, questKey: step.quest, questName: step.questName })) { danger.nextIsFight = danger.flee.name; danger.flee = null; }
        const freed = await Questing.freeHands({ sdk, actions, said: saidInStep(sdk, result) }); // the next try has them free
        if (freed) result.freed = freed.join(", ");
        // What it took off is in its bag now and was made by no step.
        result.made = Questing.madeBy(step, [...inv, ...wornFirst].map(i => i.name), sdk.getInventory().map(i => i.name), Inventory.rubbish);
        result.used = Questing.usedBy(inv.map(i => i.name), sdk.getInventory().map(i => i.name));
        result.qhMoved = Boolean(on?.moved) && !step.again; // a step of before is not the one the guide shows: judged by what it made
        result.qhNext = on?.next ?? (after ? after.message : null);
    } else if (["milk", "pick", "mill", "flour", "talk", "shear", "spin", "loc"].includes(step.do)) {
        // Cook's Assistant's errands (Questing). Each is judged by the item it brings (or the quest tab, for the talk).
        const holds = name => sdk.getInventory().some(i => Activity.exactly(name).test(i.name));
        const go = async (at, tolerance = 2) => { const r = await actions.walkTo(at.x, at.y, tolerance, { z: at.z ?? 0, run: true }); return r?.success === false ? "failed: " + String(r.message ?? "").slice(0, 60) : "ok"; };
        // Underground with no planned way in (the Wizards' Tower basement): walk to the ladder above and climb down first.
        const climbVia = async () => {
            // Underground with its errand on the surface (the skull taken from the Wizards' Tower basement, the coffin next): climb
            // out by the nearest ladder or stairs in view that offers Climb-up, as a player does (seen 2026-12-18: Spook stood at the
            // altar asking for a route to Lumbridge until its session ended).
            if (Questing.climbOut(here, step.at)) {
                const up = sdk.findNearbyLoc?.(/^(ladder|staircase|stairs)$/i, { radius: 32, option: "Climb-up" });
                if (up) {
                    if (Math.max(Math.abs(up.x - here.x), Math.abs(up.y - here.y)) > 2) result.walk = await go({ x: up.x, y: up.y, z: here.z ?? 0 }, 2);
                    await actions.interactLoc(up, "Climb-up", { timeoutTicks: 30 }); await sdk.waitForTicks(3); result.climbed = "up " + up.x + "," + up.y;
                }
                return;
            }
            if (!(step.via && here.y < step.via.below && step.at.y >= step.via.below)) return;
            result.walk = await go(step.via.ladder, 3);
            const ladder = sdk.findNearbyLoc?.(/^ladder$/i, { radius: 8, option: step.via.option });
            if (ladder) { await actions.interactLoc(ladder, step.via.option, { timeoutTicks: 30 }); await sdk.waitForTicks(3); result.climbed = ladder.x + "," + ladder.y; }
        };
        result.quest = step.questName;
        if (step.do === "milk") {
            // The dairy cow is a map object, not an NPC. Milk it (its option), else use the bucket on it.
            const fields = Questing.dairyCows({ sdk, here, skip: f => Places.avoid(places, Places.key("dairy", f.x, f.y), now) });
            for (const field of fields) {
                result.walk = await go(field, 5);
                // The cow stands in a gated pen (seen in game: the cow at 3172, 3317, the gate at 3176-3177, 3315). Milk it; if that does
                // not reach it, walk to the cow (approach: the planner opens the pen's gate) and milk again.
                let milked = await actions.interactLoc(/^dairy cow$/i, "Milk", { timeoutTicks: 20 });
                if (!holds("Bucket of milk") && await approach(sdk.findNearbyLoc?.(/^dairy cow$/i))) milked = await actions.interactLoc(/^dairy cow$/i, "Milk", { timeoutTicks: 20 });
                if (!holds("Bucket of milk")) { await actions.useItemOnLoc?.(/^bucket$/i, /^dairy cow$/i); await sdk.waitForTicks(6); }
                places = Places.note(places, Places.key("dairy", field.x, field.y), holds("Bucket of milk"), now);
                result.errand = holds("Bucket of milk") ? "milked" : String(milked?.message ?? "no milk").slice(0, 60);
                if (holds("Bucket of milk")) break;
            }
            if (!fields.length) result.errand = "no dairy cow field left to try";
        } else if (step.do === "shear") {
            // Shear sheep in Fred's field until it has enough wool or the bag is full; a sheared sheep regrows in 50 ticks (Wiki) and some
            // run off ("Persistence is the key"), so a miss is retried on another. A fenced field: walk to a sheep once (approach) and shear again.
            result.walk = await go(step.at, 6);
            const wool = () => sdk.getInventory().filter(i => /^wool$/i.test(i.name)).length;
            const start = wool();
            let misses = 0, opened = false;
            // A sheep that got away ("The... whatever it is... manages to get away from you!") is left for another: the nearest one clicked
            // again and again kept Quest 01 at one sheep for 11 minutes (seen live).
            const gotAway = new Set();
            // The Thing (a creature dressed as a sheep) is learned by its NPC id the first time it escapes, and never sheared again.
            const shun = [...(life?.shunNpcs ?? [])];
            for (let i = 0; i < 60 && wool() - start < step.want && sdk.getInventory().length < 28 && misses < 6; i++) {
                const had = wool(), since = lastSerial(sdk);
                const sheep = Questing.nextSheep(sdk.getNearbyNpcs?.({ radius: 14 }) ?? [], gotAway, shun);
                if (!sheep && gotAway.size) gotAway.clear();
                const sheared = await actions.interactNpc(sheep ?? /^sheep$/i, "Shear", { timeoutTicks: 15 });
                await sdk.waitForTicks(1);
                if (wool() > had) { misses = 0; continue; }
                misses += 1;
                const tried = sheep?.index ?? sheared?.npc?.index;
                if (tried != null) gotAway.add(tried);
                const thingId = sheep?.id ?? sheared?.npc?.id;
                // The Thing rears and runs 3 ticks after the click (SheepShearer.Quest.js): its message may not be in yet.
                if (thingId != null && !shun.includes(thingId) && !Questing.thingGotAway(recentMessages(sdk, since))) await sdk.waitForTicks(2);
                if (thingId != null && !shun.includes(thingId) && Questing.thingGotAway(recentMessages(sdk, since))) { shun.push(thingId); result.shunNpcs = [...shun]; }
                // What the client saw on a miss (seen seen live: a bot with shears, 0 wool in two steps, no reason kept).
                if ((result.shearMisses ??= []).length < 4) result.shearMisses.push({ click: String(sheared?.message ?? sheared?.reason ?? (sheared?.success ? "ok" : "failed")).slice(0, 60),
                    sheep: sheared?.target ? sheared.target.x + "," + sheared.target.y + " " + (sheared.target.options ?? []).join("/") : null, messages: recentMessages(sdk, since).slice(0, 2) });
                if (!opened && misses >= 2) { opened = true; await approach(sdk.findNearbyNpc?.(/^sheep$/i, { option: "Shear" })); }
            }
            result.errand = "sheared " + (wool() - start) + " wool";
        } else if (step.do === "spin") {
            // Up to the wheel and spin every wool into balls in the make menu; judged by the balls it holds.
            result.walk = await go(step.at, 3);
            const balls = () => sdk.getInventory().filter(i => /^ball of wool$/i.test(i.name)).length;
            const start = balls();
            // The castle wheel is reached from inside its room only (seen 2026-12-17: from 3207,3212 "I can't reach that!"): when the game
            // says so, walk to the wheel itself with the SDK's walk (the route planner opens the room's door) and click again.
            const since = lastSerial(sdk);
            const clicked = await actions.interactLoc(/^spinning wheel$/i, "Spin", { timeoutTicks: 20 });
            const wheel = sdk.findNearbyLoc?.(/^spinning wheel$/i);
            const blocked = Boolean(wheel && cannotReach(sdk, since));
            if (blocked && await approach(wheel)) await actions.interactLoc(wheel, "Spin", { timeoutTicks: 20 });
            let made = await actions.makeFromMenu(/ball of wool/i, 28);
            // Audit lead (wheel issue): what the client saw, then the other way a player opens the same menu: wool used on the wheel
            // (Spinning.Crafting.js handles both; MakeScript uses this one).
            const me2 = sdk.location(sdk.self());
            result.spin = { at: me2 ? me2.x + "," + me2.y + "," + me2.z : null, wheel: wheel ? (wheel.x + "," + wheel.y + "," + (wheel.z ?? "?")) : "not in view", reach: blocked ? "could not reach" : "ok",
                wool: sdk.getInventory().filter(i => /^wool$/i.test(i.name)).length, click: String(clicked?.message ?? (clicked?.success ? "ok" : "failed")).slice(0, 50),
                menu: String(made?.message ?? (made?.success ? "ok" : "none")).slice(0, 50), messages: recentMessages(sdk, since) };
            // Live (a bot-12-17): two tiles from the castle wheel, Spin and wool-on-wheel both end idle with no message and no
            // menu, so no "can't reach" ever triggered the walk. No menu at all: walk to the wheel (the SDK's walk opens the room's door)
            // and click again, before the other way of opening the menu.
            // A tile next to the wheel can be on the far side of a wall (owner, 2026-12-17: the bot stood at 3209,3211, outside the
            // room, with the wheel at 3209,3212 through the wall). So try each side of the wheel the planner reaches exactly, stand
            // there and click again, until the menu opens: a side that answers is a side in the same room.
            if (!made?.success && wheel) {
                result.spin.sides = [];
                const z = wheel.z ?? here.z ?? 0;
                for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
                    const side = { x: wheel.x + dx, y: wheel.y + dy, z };
                    const at3 = sdk.location(sdk.self());
                    let route = null;
                    try { route = await plan?.(side.x, side.y, z, { exact: true }); } catch { route = null; }
                    if (plan && route?.result !== "planned") { result.spin.sides.push(side.x + "," + side.y + ": no route"); continue; }
                    if (!(at3 && at3.x === side.x && at3.y === side.y)) await actions.walkTo(side.x, side.y, 0, { z, run: true });
                    await actions.interactLoc(wheel, "Spin", { timeoutTicks: 20 });
                    made = await actions.makeFromMenu(/ball of wool/i, 28);
                    const me3 = sdk.location(sdk.self());
                    result.spin.sides.push(side.x + "," + side.y + ": stood " + (me3 ? me3.x + "," + me3.y : "?") + ", " + (made?.success ? "menu" : "no menu"));
                    if (made?.success) break;
                }
            }
            if (!made?.success && wheel) {
                const used = await actions.useItemOnLoc(/^wool$/i, /^spinning wheel$/i, { timeoutTicks: 20 });
                made = await actions.makeFromMenu(/ball of wool/i, 28);
                result.spin.useOn = String(used?.message ?? (used?.success ? "ok" : "failed")).slice(0, 50) + " / " + String(made?.message ?? (made?.success ? "menu ok" : "no menu")).slice(0, 40);
            }
            if (!made?.success) result.errand = String(made?.message ?? "no menu").slice(0, 60);
            for (let t = 0, last = -1; t < 90; t++) { await sdk.waitForTicks(2); const b = balls(); if (!sdk.getInventory().some(i => /^wool$/i.test(i.name))) break; if (b === last && t > 6) break; last = b; }
            result.errand = result.errand ?? "spun " + (balls() - start) + " balls of wool";
        } else if (step.do === "pick") {
            result.walk = await go(step.at, 6);
            let picked = await actions.interactLoc(/^wheat$/i, "Pick", { timeoutTicks: 20 });
            // The wheat field is fenced like the cows' pen: walk to the wheat (approach) and pick again.
            if (!holds("Grain") && await approach(sdk.findNearbyLoc?.(/^wheat$/i, { option: "Pick" }))) picked = await actions.interactLoc(/^wheat$/i, "Pick", { timeoutTicks: 20 });
            for (let t = 0; t < 3 && !holds("Grain"); t++) await sdk.waitForTicks(1);
            result.errand = holds("Grain") ? "picked grain": String(picked?.message ?? "no grain").slice(0, 60);
        } else if (step.do === "mill" || step.do === "flour") {
            // Up to the hopper, grain in, operate the controls; down to the bin, the pot on it.
            if (step.do === "mill") {
                result.walk = await go(step.at, 3);
                const poured = await actions.useItemOnLoc(/^grain$/i, /^hopper$/i, { timeoutTicks: 20 });
                const operated = await actions.interactLoc(/^hopper controls$/i, "Operate", { timeoutTicks: 20 });
                result.mill = [String(poured?.message ?? "").slice(0, 50), String(operated?.message ?? "").slice(0, 50)];
            }
            result.walk = await go(step.bin ?? step.at, 3);
            const filled = await actions.useItemOnLoc(/^pot$/i, /^flour bin$/i, { timeoutTicks: 20 });
            if (!holds("Pot of flour")) await actions.interactLoc(/^flour bin$/i, "Empty", { timeoutTicks: 20 });
            for (let t = 0; t < 2 && !holds("Pot of flour"); t++) await sdk.waitForTicks(1);
            result.errand = holds("Pot of flour") ? "filled the pot" : String(filled?.message ?? "no flour").slice(0, 60);
        } else if (step.do === "loc") {
            // A quest's loc clicked with its own options in turn (The Restless Ghost: the coffin opened then searched, the altar searched),
            // only those it offers now; from underground the ladder first, as a talk does. Then the boxes the click opens are read on.
            await climbVia();
            result.walk = await go(step.at, 2);
            const re = Activity.exactly(step.loc);
            result.clicked = [];
            for (const option of [step.option].flat()) {
                if (!sdk.findNearbyLoc?.(re, { option })) continue;
                let r = await actions.interactLoc(re, option, { timeoutTicks: 25 });
                if (!r?.success && /can.t reach/i.test(String(r?.message ?? ""))) { if (await approach(sdk.findNearbyLoc?.(re, { option }))) r = await actions.interactLoc(re, option, { timeoutTicks: 25 }); }
                result.clicked.push(option + ": " + String(r?.message ?? "").slice(0, 40));
                await sdk.waitForTicks(option === "Open" ? 5 : 2);
            }
            for (let t = 0; t < 10; t++) { const d = sdk.getDialog?.(); if (!d || d.options?.length) break; sdk.continueDialog(); await sdk.waitForTicks(1); }
            result.got = (step.products ?? []).filter(holds);
            result.questDone = questDone(step.questName);
        } else {
            await climbVia();
            // The ghost rises from its coffin: the loc opened first, where it stands (The Restless Ghost), then the NPC talked to.
            if (step.opens) {
                result.walk = await go(step.at, 2);
                const named = Activity.exactly(step.opens.loc), find = o => o && sdk.findNearbyLoc?.(named, { radius: 6, option: o });
                const opt = [step.opens.option, step.opens.already].find(find), shut = find(opt); // already open: Search raises it too
                if (shut) { const r = await actions.interactLoc(shut, opt, { timeoutTicks: 25 }); result.opened = step.opens.loc + ": " + String(r?.message ?? "").slice(0, 40); await sdk.waitForTicks(6); }
            }
            // Where the NPC is: the map's NPC clusters by name (sdk.npcClusters) first, the nearest within 40 tiles of the quest's stored tile
            // (several NPCs share a name), else that tile (TSPS's own quest table or the Wiki).
            const site = (() => { try { return (sdk.npcClusters("names", [String(step.npc).toLowerCase()], step.at) ?? [])
                .filter(c => (c.z ?? 0) === (step.at.z ?? 0) && Math.max(Math.abs(c.x - step.at.x), Math.abs(c.y - step.at.y)) <= 40)[0] ?? null; } catch { return null; } })();
            result.npcFrom = site ? "map" : "table";
            result.walk = await go(site ? { x: site.x, y: site.y, z: site.z ?? step.at.z ?? 0 } : step.at, 4);
            let talked;
            try { talked = await actions.talkTo(Activity.exactly(step.npc), { timeoutTicks: 30 }); }
            catch (e) { if (!/no NPC options/i.test(String(e?.message))) throw e; result.watched = await watchScene(40, 18, step.prefer); talked = { success: false, message: "in a scene" }; }
            // Behind a door: walked up to, doors opened, asked again (throughDoors).
            if (!talked?.success) talked = await throughDoors(talked, () => actions.talkTo(Activity.exactly(step.npc), { timeoutTicks: 30 }), talked?.npc ?? sdk.findNearbyNpc?.(Activity.exactly(step.npc)), { timeoutToo: true });
            const said = [];
            // Lines read as well as options picked: a talk with no menu (Juliet taking the potion, Father Lawrence) still moved on.
            let lines = 0;
            for (let turn = 0; turn < 60 && talked?.success; turn++) {
                const d = sdk.getDialog?.();
                // A quest's scene pauses between its lines: wait it out, continuing, before walking off.
                if (!d) { if (step.questName && lines + said.length > 0) result.watched = (result.watched ?? 0) + await watchScene(40, 18, step.prefer); break; }
                const options = d.options ?? (d.kind === "options" ? d.options : null);
                if (options?.length) {
                    const texts = options.map(o => o.text ?? o);
                    const i = Questing.chooseOption(texts, step.prefer);
                    said.push(String(texts[i < 0 ? 0 : i]).replace(/<[^>]*>/g, "").slice(0, 40));
                    sdk.clickDialog(i < 0 ? 0 : i);
                } else { sdk.continueDialog(); lines += 1; }
                // The next line comes a tick later: read on as soon as it shows, as a player clicks through (at most 3 ticks).
                const shown = JSON.stringify(d);
                for (let t = 0; t < 3; t++) { await sdk.waitForTicks(1); if (JSON.stringify(sdk.getDialog?.() ?? null) !== shown) break; }
            }
            result.said = said;
            result.lines = lines;
            result.questDone = questDone(step.questName);
            if (!talked?.success) result.errand = String(talked?.message ?? "could not talk").slice(0, 60);
        }
    } else if (step.do === "wait") {
        await sdk.waitForTicks(Math.min(100, step.ticks ?? 50));
        result.waited = step.ticks ?? 50;
    } else if (step.do === "home") {
        // The spellbook's Home Teleport (a client click); the cast takes about 16 seconds and is interrupted by combat.
        const from = sdk.getPlayer?.() ?? here, since = lastSerial(sdk);
        try { sdk.spellOnTarget?.(step.spell ?? "Lumbridge Home Teleport"); } catch (error) { result.home = String(error?.message ?? error).slice(0, 80); }
        for (let t = 0; t < 40 && !result.home; t++) {
            await sdk.waitForTicks(1);
            const p = sdk.getPlayer?.() ?? {};
            if (Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y)) > 30) result.home = "teleported";
        }
        if (!result.home) result.home = World.gameSays(sdk, 5).filter(m => (m.serial ?? 0) > since).map(m => m.text).join(" / ").slice(0, 80) || "did not teleport";
    } else if (step.do === "open-pouches") {
        result.pouches = await openPouchesNow(sdk, true);
    } else if (step.do === "rub") {
        // Rub the lamp (Read the book): the skill choice opens (xpreward); each skill in its order until the game takes one. A skill under
        // the lamp's level, or one the lamp does not offer, is refused by the action without a click; the next is tried.
        const item = sdk.getInventory().find(i => i.slot === step.slot && i.name === step.item) ?? sdk.getInventory().find(i => i.name === step.item);
        if (!item) result.rub = "not carried";
        else {
            const at = (item.options ?? []).findIndex(o => o && Activity.exactly(step.option).test(o));
            sdk.useItem(item.slot, at >= 0 ? at + 1 : 1);
            const tried = [];
            let chosen = null;
            for (const skill of step.skills) {
                const r = await actions.chooseXpReward(skill, { timeoutTicks: tried.length ? 3 : 10 });
                if (r?.success) { chosen = skill; break; }
                tried.push(skill + ":" + (r?.reason ?? "failed"));
                if (r?.reason === "not-open" || r?.reason === "timeout") break;
            }
            result.rub = chosen ? step.item + " for " + chosen : "refused (" + tried.join(", ").slice(0, 80) + ")";
            result.rewarded = chosen;
            if (!chosen) {
                // "Nothing interesting happens" (a quest lamp before its quest lets it) or no skill it may take: left for a while.
                await actions.closeInterface?.();
                places = Places.note(places, Places.key("reward", 0, 0, String(step.item).toLowerCase()), false, now);
            }
        }
    } else if (step.do === "slayer-assign") {
        // A Slayer master's Assignment (Slayer): walk to them, ask, read the dialogue through; judged by the task the overlay then shows.
        result.walk = await walkTile(step.at, 4, walkMs(step.at));
        const esc = n => String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp("^(" + step.names.map(esc).join("|") + ")$", "i");
        const before = sdk.getSlayerTask?.() ?? null;
        let asked = await actions.interactNpc(re, "Assignment", { timeoutTicks: 30 });
        // A master who offers no Assignment option on this form: talk, and pick the assignment in the dialogue.
        if (!asked?.success) asked = await actions.interactNpc(re, "Talk-to", { timeoutTicks: 30 });
        result.asked = asked?.success ? "ok" : String(asked?.message ?? "failed").slice(0, 60);
        // What the master said: a refusal names the levels asked for, kept in its memory (Slayer.mastersAfter).
        result.heard = [];
        result.lines = await watchScene(30, 6, ["i need another assignment", "assignment", "task", "yes"], result.heard);
        const after = sdk.getSlayerTask?.() ?? null;
        result.slayerTask = after?.task ? after.remaining + " " + after.task + " (" + (after.master ?? step.master) + ")" : null;
        result.newTask = Boolean(after?.task) && (after.task !== before?.task || after.remaining !== before?.remaining || after.master !== before?.master);
        places = Places.note(places, Places.key("slayer", step.at.x, step.at.y, step.master.toLowerCase()), result.newTask, now);
    } else if (step.do === "equip") {
        const re = new RegExp("^" + String(step.item).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
        const done = await actions.equipItem(re);
        // Worn in any slot (an amulet for a quest too), not only the weapon's (seen live: the Ghostspeak amulet).
        result.equipped = (() => { try { return (sdk.getEquipment?.() ?? []).some(i => re.test(i?.name ?? "")) || re.test(sdk.getEquipmentItem?.(3)?.name ?? ""); } catch { return false; } })();
        if (!result.equipped) result.equip = String(done?.message ?? "not wielded").slice(0, 80);
    } else if (step.do === "fight") {
        // Walk to the monsters, then fight one at a time: attack the nearest that nobody else is fighting, wait for the fight to end,
        // pick up the loot it values, bury bones when it trains Prayer, eat below `eatBelow` of its hitpoints and leave below `leaveBelow`.
        const departure = Fighting.departure(sdk, step);
        if (departure.restock && !attacked) return { ...result, restock: departure.restock };
        result.walk = departure.walk ? await walkTile(step.area, 6, walkMs(step.area)) : "ok";
        if (!departure.walk) result.heldPosition = true;
        // No way there (a Shantay pass on the way from the Ruins of Unkah, Mid 8 2026-12-20, picking desert monster after desert
        // monster): the item bought or the place gated, as for gathering, and this cluster set aside; no fight from where it stands.
        await routeFailed(step.area, result.walk);
        if (result.cutOff && !result.fareAsked) places = Places.note(places, step.k, false, now);
        if (!result.cutOff) { const none = Places.noWay(places, result.walk, step.area, sdk.location(sdk.self()), now); if (none) { places = Places.note(none.places, step.k, false, now); result.cutOff = none.cut; } }
        const hp = () => { const p = sdk.getPlayer?.() ?? {}; return (p.hitpoints ?? maxHp) / maxHp; };
        retaliateOn();
        // Melee: the combat-tab button for the skill it trains (Fighting.meleeStyle), clicked when another is selected.
        if (step.style !== "magic" && step.style !== "ranged") {
            const lvOf = s => sdk.getSkills().find(k => String(k.name).toLowerCase() === s)?.level ?? 1;
            const focus = /^skills\/(attack|strength|defence)$/.exec(chose?.key ?? "")?.[1] ?? /^(attack|strength|defence) \d+/.exec(goal?.milestone ?? "")?.[1] ?? null;
            const pickStyle = Fighting.meleeStyle({ levels: { attack: lvOf("attack"), strength: lvOf("strength"), defence: lvOf("defence") }, focus, trains: s => policy.trains?.(s) !== false });
            const current = (() => { try { return sdk.getCombatStyle?.()?.slot ?? null; } catch { return null; } })();
            if (pickStyle && current !== pickStyle.slot) { try { sdk.write.setCombatStyle(pickStyle.slot); await sdk.waitForTicks(1); } catch { } }
            if (pickStyle) result.melee = pickStyle.skill;
        }
        const combatXp = () => sdk.getSkills().filter(s => /^(attack|strength|defence|hitpoints|ranged|magic)$/i.test(s.name)).reduce((t, s) => t + (s.experience ?? 0), 0);
        // Magic (Styles): autocast the kit's spell when it wields a staff (the combat tab's selector), else cast it by hand at each
        // target, as a player without a staff does. Ranged or melee: autocast off, so the bow or weapon fights.
        const me = (() => { try { return sdk.self(); } catch { return null; } })();
        const autocasting = () => { try { return sdk.autocastSpell?.(me) ?? null; } catch { return null; } };
        let byHand = false;
        if (step.style === "magic" && step.spell) {
            const staff = (() => { try { return sdk.staffEquipped?.(me) === true; } catch { return false; } })();
            if (staff && autocasting() !== step.spell) await actions.setAutocast?.(step.spell);
            byHand = autocasting() !== step.spell;
            result.magic = step.spell + (byHand ? " by hand" : " autocast");
        } else if (autocasting()) await actions.setAutocast?.(null);
        if (step.style === "ranged") result.ranged = (sdk.getEquipmentItem?.(3)?.name ?? "?") + (step.ammo ? " + " + step.ammo : "");
        const strike = async target => {
            if (byHand && !Fighting.attackable(sdk, [target], true)) return { success: false, reason: "cant_reach", target };
            return byHand ? actions.castSpell(target, step.spell, { timeoutTicks: 15 }) : actions.attack(target, { timeoutTicks: 15 });
        };
        const targetRe = Activity.exactly(step.target);
        // Outcomes from what the client sees: the target's health bar (its hitpoints in the scene), its disappearance, our own health.
        // A kill counts only when the target's bar reached zero, or it vanished right after its bar was nearly empty; XP alone is not a kill.
        const foodCount = () => sdk.getInventory().filter(edible).length;
        const food0 = foodCount();
        let kills = 0, probable = 0, misses = 0, damage = 0, unfinished = 0, gainedXp = 0, futile = 0;
        const failedAt = new Set();
        let intruded = 0;
        const walkedTo = new Set();
        const looked = new Set();
        let searched = 0, letOut = 0, moves = 0;
        const dodge = {};
        result.fight = [];
        for (let round = 0; round < step.kills && misses < 4 && !result.left && !result.cutOff; round++) {
            if (step.eatBelow && hp() < step.eatBelow) await actions.eatFood(Fighting.FOOD);
            if (hp() < step.leaveBelow) { result.left = "health low (" + Math.round(hp() * 100) + "%)" + (step.eatBelow ? "" : ", no food"); break; }
            const xp = combatXp();
            // Something else attacking it (a giant rat at the frogs; the owner, 2026-12-20): it turns on that first when it can beat it,
            // eating as in any fight, and leaves when it cannot (Danger.intruder), instead of walking after frogs while it is bitten.
            const other = intruded < 6 ? Danger.intruder({ attackers: Danger.threats({ npcs: sdk.getNearbyNpcs?.({ radius: 10 }) ?? [], me: sdk.getPlayer?.() ?? {} }), isTarget: n => targetRe.test(n.name ?? ""),
                level: Fighting.combatLevel(lvAll), hp: hp(), rules: policy, persona, food: foodCount() }) : null;
            if (other?.do === "flee") { result.left = "attacked by " + (other.npc.name ?? "something") + " (level " + (other.npc.combatLevel ?? "?") + ") it cannot beat"; break; }
            if (other) {
                intruded += 1;
                (result.intruders ??= []).push(other.npc.name ?? "?");
                const hit = await strike(other.npc).catch(() => null);
                const alive = () => (sdk.getNearbyNpcs?.({ radius: 12 }) ?? []).some(n => n.index === other.npc.index && (n.hitpoints ?? 1) > 0);
                for (let t = 0; hit?.success && t < 60 && alive() && hp() >= step.leaveBelow; t++) {
                    if (step.eatBelow && hp() < step.eatBelow && foodCount()) await actions.eatFood(Fighting.FOOD).catch(() => null);
                    await sdk.waitForTicks(1);
                }
                round -= 1; continue;
            }
            // The nearest one in view that offers Attack, is not facing someone else (a player's fight) and has not failed this trip; a
            // failed attempt says nothing about the next chicken, so each failure is noted with what the client saw and the next is tried.
            const mine = sdk.getPlayer?.()?.index;
            const visible = () => (sdk.getNearbyNpcs?.({ radius: 15 }) ?? []).filter(n => targetRe.test(n.name ?? "") && (n.options ?? []).some(o => /^attack$/i.test(o)) && !failedAt.has(n.index)
                && (n.interactingIndex == null || n.interactingIndex === -1 || n.interactingIndex === mine) && (n.hitpoints ?? 1) > 0);
            const candidates = visible();
            // A boss kept in: let out at its gate, or waited for between two kills, a few times at most.
            if (!candidates.length && Fighting.PENNED[step.target.toLowerCase()] && letOut++ < step.kills) { if (await Fighting.letOut({ sdk, actions, name: step.target })) { round--; continue; } misses += 1; result.fight.push(step.target + " did not come"); continue; }
            const reachable = Fighting.attackable(sdk, candidates, byHand);
            if (!reachable && searched < 3) {
                const at = sdk.location(me);
                const blocked = candidates.find(n => !walkedTo.has(n.index) && (n.z ?? 0) === (at.z ?? 0));
                if (blocked) {
                    walkedTo.add(blocked.index);
                    const since = lastSerial(sdk);
                    const moved = await approach(blocked);
                    const ready = moved && Fighting.attackable(sdk, visible(), byHand);
                    if (!Places.guildDenial(sdk.getChat?.({ limit: 10 }) ?? [], since)
                        && (ready || await openBarrier(blocked))) {
                        searched++; round--; continue; // Re-read NPCs and current style after movement.
                    }
                    failedAt.add(blocked.index);
                }
                const inView = () => Fighting.attackable(sdk, visible(), byHand) != null;
                let seen = false;
                for (let t = 0; t < 8 && !seen; t++) { await sdk.waitForTicks(1); seen = inView(); }
                searched += 1;
                if (!seen) {
                    const at = (() => { try { const l = sdk.location(sdk.self()); return { x: l.x, y: l.y, z: l.z ?? 0 }; } catch { return null; } })();
                    looked.add(at ? Math.round(at.x / 8) + "," + Math.round(at.y / 8) : "");
                    const next = at ? Fighting.nextSpot(World.clusters(sdk, "names", [String(step.target).toLowerCase()], at) ?? [], at, looked) : null;
                    if (next) { looked.add(Math.round(next.x / 8) + "," + Math.round(next.y / 8)); result.fight.push("none here, on to " + next.x + "," + next.y); await walkTile(next, 4, walkMs(next)); }
                }
                round -= 1; continue;
            }
            const chosen = reachable;
            if (!chosen && !step.quest && !kills && moves < 2 && plan) {
                // Behind a fence or a door nobody here opens: where else they live, not the same ones three times more.
                const at = sdk.location(sdk.self()); looked.add(Math.round(at.x / 8) + "," + Math.round(at.y / 8));
                const on = await Fighting.moveOn({ clusters: World.clusters(sdk, "names", [String(step.target).toLowerCase()], at) ?? [], at, looked, plan });
                if (on) { moves += 1; searched = 0; looked.add(Math.round(on.x / 8) + "," + Math.round(on.y / 8)); result.fight.push("none it can reach, on to " + on.x + "," + on.y); await walkTile(on, 4, walkMs(on)); round -= 1; continue; }
            }
            if (!chosen) { misses += 1; result.fight.push("none it can reach"); await sdk.waitForTicks(1); continue; }
            const since = lastSerial(sdk);
            const attacked = await strike(chosen);
            if (!attacked?.success) {
                misses += 1;
                const t = attacked?.target ?? chosen, p = sdk.getPlayer?.() ?? {};
                let route = null;
                if (t) { failedAt.add(t.index); try { route = (await plan?.(t.x, t.y, t.z ?? 0))?.result ?? null; } catch (error) { route = "threw"; } }
                const said = World.gameSays(sdk, 5).filter(m => (m.serial ?? 0) > since).map(m => m.text).join(" / ");
                result.attackFailures = [...(result.attackFailures ?? []), { reason: attacked?.reason ?? null, name: t?.name ?? null, at: t ? t.x + "," + t.y + "," + (t.z ?? 0) : null,
                    d: t?.distance ?? null, facing: t?.interactingIndex ?? null, route, inCombat: Boolean(p.inCombat), said: said.slice(0, 80) || null }].slice(-4);
                result.fight.push(String(attacked?.message ?? "could not attack").slice(0, 60));
                // Seen live (2026-12-17): chickens one or two tiles away, a planned route, no game message: a pen fence between. Walk to
                // that chicken with the SDK's walk (the route planner opens the gates and doors on its way), then attack it again.
                if (t && route === "planned" && !walkedTo.has(t.index)) { walkedTo.add(t.index); if (await approach(t)) failedAt.delete(t.index); }
                await sdk.waitForTicks(1); continue;
            }
            // Wait for the fight to end: not in combat for three ticks in a row, eating when low, at most a minute; watch the target's bar.
            const index = attacked.target?.index;
            const max = attacked.target?.maxHitpoints ?? null;
            let low = attacked.target?.hitpoints ?? max, gone = false, calm = 0;
            for (let t = 0; t < 100 && calm < 3; t++) {
                await sdk.waitForTicks(1);
                const seen = index != null ? sdk.getNearbyNpc?.(index) : null;
                if (seen && (seen.id === attacked.target?.id)) low = Math.min(low ?? seen.hitpoints, seen.hitpoints); else if (index != null) gone = true;
                // Eating stops its attack (the game's rule; with Auto Retaliate off nothing starts it again): it clicks the target again,
                // as a player does after a bite (owner, 2026-12-20: "the bots stop attacking", LpAlkh 9481 ate its shrimps one by one while a
                // giant rat hit it, never hitting back).
                if (step.eatBelow && hp() < step.eatBelow) {
                    await actions.eatFood(Fighting.FOOD);
                    if (hp() >= step.leaveBelow && seen && (seen.hitpoints ?? 1) > 0) { await strike(seen); result.reattacked = (result.reattacked ?? 0) + 1; }
                }
                // Its big attack coming: out of the way, then the click again (Fighting.sidestep).
                if (seen && low !== 0 && await Fighting.sidestep({ sdk, seen, size: sizeOf(world, seen), state: dodge })) { result.dodged = dodge.dodged; if (hp() >= step.leaveBelow) await strike(seen); }
                if (hp() < step.leaveBelow) { result.left = "health low (" + Math.round(hp() * 100) + "%)"; break; }
                if (gone || low === 0) break;
                // By hand: a cast is one attack, so it casts again every five ticks while the target stands.
                if (byHand && t % 5 === 4 && seen) { if (!Fighting.attackable(sdk, [seen], true)) break; const again = await actions.castSpell(seen, step.spell, { timeoutTicks: 3 }); if (again?.success === false) { result.cast = String(again.message ?? "").slice(0, 60); break; } calm = 0; continue; }
                calm = sdk.getPlayer?.()?.inCombat ? 0 : calm + 1;
            }
            const outcome = Fighting.encounter({ max, low, gone, xp: combatXp() - xp, left: Boolean(result.left) });
            // A whole exchange with the target standing, its bar never down and no XP: its hits do nothing (the game zeroes them).
            if (!gone && !result.left && max != null && low === max && combatXp() === xp && !outcome.damage) futile += 1;
            damage += outcome.damage; gainedXp += Math.max(0, combatXp() - xp);
            if (outcome.confirmed) kills += 1; else if (outcome.probable) probable += 1; else if (outcome.damage > 0 || combatXp() > xp) unfinished += 1; else misses += 1;
            // A kill it is leaving after (health low) is still looted when nothing is fighting it any more (a cow does not chase).
            if (result.left && !(outcome.killed && !sdk.getPlayer?.()?.inCombat)) break;
            // The drop lands when the death animation ends, a few ticks after the health bar reads 0: wait for something new on the
            // ground before looking (seen live: a bot killed three cows for Druidic Ritual and looked at an empty ground each time).
            if (outcome.killed) {
                const key = i => i.name + "@" + i.x + "," + i.y, seen = new Set((sdk.getGroundItems?.({ radius: 3 }) ?? []).map(key));
                for (let t = 0; t < 8 && !(sdk.getGroundItems?.({ radius: 3 }) ?? []).some(i => !seen.has(key(i))); t++) await sdk.waitForTicks(1);
            }
            // Loot within a few tiles: what it values, while there is room (coins stack).
            // What it picks up is its own decision (Fighting.wantsLoot: worth, use, quests, its personality); the reason is kept.
            result.looted = result.looted ?? [];
            // Its own arrows, where they fell (under and around the target): picked up, as a player does to keep training.
            if (step.ammo) for (const a of (sdk.getGroundItems?.({ radius: 8 }) ?? []).filter(i => String(i.name).toLowerCase() === step.ammo.toLowerCase()).slice(0, 3)) await actions.pickupItem(a, { timeoutTicks: 10 });
            const lootPrice = i => economy?.priceOf?.(i.id) ?? guidePrice(i.id);
            for (const item of Fighting.lootOrder(sdk.getGroundItems?.({ radius: 3 }) ?? [], { needs: [...(step.questNeeds ?? []), ...helperNeeds], price: lootPrice })) {
                const want = Fighting.wantsLoot(item.name, { rules: policy, persona, price: lootPrice(item), free: 28 - sdk.getInventory().length,
                    wielded: sdk.getEquipmentItem?.(3)?.name ?? null, questNeeds: [...(step.questNeeds ?? []), ...helperNeeds], coins: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0) });
                if (!want.take) { if (result.looted.length < 12) result.looted.push("left " + item.name + ": " + want.why); continue; }
                const got = await actions.pickupItem(item, { timeoutTicks: 10 });
                if (result.looted.length < 12) result.looted.push((got?.success === false ? "missed " : "took ") + item.name + ": " + want.why);
            }
            if (step.bury) for (const bone of sdk.getInventory().filter(i => /^bones$/i.test(i.name))) { sdk.useItem(bone.slot, 1); await sdk.waitForTicks(2); }
            if (sdk.getInventory().length >= 28 || result.left) break;
        }
        result.kills = kills;
        result.encounter = { monster: step.target, kills, probable, unfinished, damage, xp: gainedXp, futile, food: Math.max(0, food0 - foodCount()), retreated: Boolean(result.left), died: Boolean(sdk.getPlayer?.()?.hitpoints === 0) };
        if (result.left) {
            const safe = await nearestBank(world, plan, sdk.location(sdk.self()), { places, now, radius: 120, coins: coinsHeld(sdk) });
            if (safe) await walkTile(safe, 3, walkMs(safe));
            places = Places.note(places, step.k, false, now);
        }
        // Not one attack landed (out of reach, behind a fence, or others fighting them all): remember it, so the next step tries
        // another way (another monster, or another way to earn) rather than walk back to the same ones.
        else if (Fighting.unreachableFight({ kills, probable, unfinished, misses, rounds: step.kills })) { places = Places.note(places, step.k, false, now); result.unreachable = step.target; }
    } else if (step.do === "produce") {
        // Pick until the bag is full, as a player clears a field: what is in view (findNearbyLoc) is what it picks; a picked-clean field
        // regrows in 50 ticks, so it waits a little before giving up. A field with nothing to pick is remembered.
        result.walk = await walkTile(step.at, 6, walkMs(step.at));
        const re = Activity.exactly(step.target), item = Activity.exactly(step.item);
        const count = () => sdk.getInventory().filter(i => item.test(i.name)).reduce((n, i) => n + (i.amount ?? i.count ?? 1), 0);
        const start = count();
        let misses = 0, opened = false;
        for (let i = 0; i < 40 && sdk.getInventory().length < 28 && misses < 4; i++) {
            if (!sdk.findNearbyLoc?.(re, { radius: 14, option: step.option })) { misses += 2; await sdk.waitForTicks(10); continue; }
            const had = count();
            await actions.interactLoc(re, step.option, { timeoutTicks: 15 });
            await sdk.waitForTicks(2);
            if (count() > had) { misses = 0; continue; }
            misses += 1;
            // A fenced field: walk to the plant once (approach) and try again.
            if (!opened) { opened = true; await approach(sdk.findNearbyLoc?.(re, { radius: 14, option: step.option })); }
        }
        result.picked = count() - start;
        result.errand = result.picked > 0 ? "picked " + result.picked + " " + step.item + " (" + step.from + ")" : "nothing to pick here (" + step.from + ")";
        places = Places.note(places, step.k, result.picked > 0, now);
    } else if (step.do === "smelt" || step.do === "smith") {
        // Smelt: use the ore on the furnace and choose the bar in the make menu. Smith: use the bars on the anvil and choose the item.
        // Then wait while the inputs go down, as a player watches the batch. Judged by what was made and Smithing XP (Activity.verdict).
        // Checked by its route, not as the crow flies: a toll it cannot pay closes one (seen live: a bot, 6 coins, walked to the
        // Al Kharid furnace and stood at the gate). None it can reach: the step ends.
        const chosen = step.do === "smelt" ? step.furnace : step.anvil;
        const doneQuest = name => { try { return Boolean(sdk.questComplete(sdk.self(), name)); } catch { return false; } };
        const options = Smithing.nearest(world, step.do === "smelt" ? "Furnace" : "Anvil", here, places, now, step.do === "smelt" ? "furnace" : "anvil", doneQuest).slice(0, 3);
        // The one it decided on, when its route is planned and affordable (one search); else the best of the rest by route. Ranking all of
        // them overrode a good choice (seen live: Falador lost to Entrana by the Port Sarim boat, which the walk cannot take).
        const place = (chosen && (await byRoute(plan, [chosen], poss.coins.carried))[0]) ?? (options.length ? await nearestByRoute(plan, options.filter(o => o.k !== chosen?.k), poss.coins.carried) : chosen);
        if (!place) { result.smelt = result.smith = ["no " + (step.do === "smelt" ? "furnace" : "anvil") + " it can reach"]; result.unreachable = true; }
        else {
        result[step.do === "smelt" ? "furnaceAt" : "anvilAt"] = { name: place.name, x: place.x, y: place.y };
        result.walk = await walkTile({ x: place.x, y: place.y, z: place.z ?? 0 }, 3, walkMs(place));
        const held = re => sdk.getInventory().filter(i => re.test(i.name)).length;
        const input = Activity.exactly(step.do === "smelt" ? step.ores[0] : step.bar);
        const before = held(input);
        const log = [];
        // Indoors (Doric's anvils behind his door, seen live: four "I can't reach that!" and no grid): when the game says it cannot
        // reach, walk to the furnace or anvil with the SDK's walk (the planner opens the doors) and use it again, once.
        let approached = false;
        for (let tries = 0; tries < 3 && held(input) > 0; tries++) {
            const start = held(input), since = lastSerial(sdk);
            if (step.do === "smelt") {
                const used = await actions.useItemOnLoc(input, /^furnace$/i, { timeoutTicks: 20 });
                if (!used?.success) { log.push(used?.message ?? "could not use the ore"); if (approached || !cannotReach(sdk, since)) break; }
                else {
                    const made = await actions.makeFromMenu(step.bar, 28);
                    if (!made?.success) log.push(String(made?.message ?? "no menu").slice(0, 80));
                }
            } else {
                // The SDK's anvil action: the bar on the anvil, then the product from TSPS's smithing grid (All of them).
                const made = await Smithing.strike({ actions, product: step.product, bar: input });
                if (!made?.success) log.push(String(made?.message ?? "could not smith").slice(0, 80));
            }
            if (held(input) === start && !approached && cannotReach(sdk, since)) {
                approached = true;
                log.push("could not reach it: " + ((await approach({ name: place.name, x: place.x, y: place.y, z: place.z ?? 0 })) ? "walked to it" : "no way in"));
                continue;
            }
            let last = held(input), still = 0;
            while (still < 8 && held(input) > 0) { await sdk.waitForTicks(1); const n = held(input); still = n < last ? 0 : still + 1; last = n; }
            if (held(input) === start) { if (step.do === "smith" && held(input) < step.bars) break; continue; }
            if (step.do === "smith" && held(input) < step.bars) break;
        }
        result[step.do] = log.length ? log : held(input) + " left of " + before;
        places = Places.note(places, place.k ?? step.k, held(input) < before, now);
        }
    } else if (step.do === "book") {
        // Another spellbook, at the altar that gives it (Production: a method cast from it).
        const bookNow = () => { try { return sdk.spellbook?.(sdk.self()) ?? null; } catch { return null; } };
        result.walk = await walkTile(step.at, 2, walkMs(step.at));
        for (let n = 0; n < 3 && result.walk === "ok" && bookNow() !== step.book; n++) {
            const altar = (sdk.getNearbyLocs?.({ radius: 10 }) ?? []).find(l => step.ids.includes(l.id) || step.ids.includes(l.displayId)), pray = (altar?.options ?? []).find(o => /^(pray|pray-at|venerate)$/i.test(o ?? ""));
            if (!pray) break;
            await actions.interactLoc(altar, pray, { timeoutTicks: 20 });
            for (let t = 0; t < 8 && bookNow() !== step.book; t++) { const yes = (sdk.getDialog?.()?.options ?? []).find(o => /^yes\b/i.test(String(o))); if (yes) sdk.clickDialogByText(yes); await sdk.waitForTicks(1); }
        }
        result.bookNow = bookNow();
        places = Places.note(places, step.k, result.bookNow === step.book, now);
    } else if (step.do === "spell") {
        // A spell that is not cast at a monster: on an item, on itself, on a loc or on something lying about (Production.castSpell).
        const xpOf = () => sdk.getSkills().find(s => /^magic$/i.test(s.name))?.experience ?? 0, xp0 = xpOf(), inBag = n => sdk.getInventory().filter(i => i.name === n).reduce((a, i) => a + (i.amount ?? i.count ?? 1), 0);
        if (step.area) result.walk = await walkTile(step.area, 3, walkMs(step.area));
        const others = kind => (kind === "npc" ? (sdk.getNearbyNpcs?.({ radius: 9 }) ?? []).filter(n => (n.options ?? []).some(o => /^attack$/i.test(o))) : sdk.getNearbyPlayers?.({ radius: 9 }) ?? []).sort((a, b) => (a.distance ?? 99) - (b.distance ?? 99));
        // No monster in view to cast it on: to the nearest weak ones, as for a combat spell.
        if (step.cast === "npc" && !others("npc")[0]) {
            const spots = (world.monstersUpTo?.(World.surface(sdk.getPlayer?.() ?? here), 20) ?? []).filter(a => a.distance <= 150 && !WILD(a) && !Places.avoid(places, Places.key("cast", a.x, a.y), now));
            result.walk = (await Production.toTarget({ spots, pick: () => others("npc")[0] ?? null, wait: () => sdk.waitForTicks(1), walk: s => walkTile({ x: s.x, y: s.y, z: s.z ?? 0 }, 4, walkMs(s)), none: s => { places = Places.note(places, Places.key("cast", s.x, s.y), false, now); } })).walk;
        }
        const castFrom = lastSerial(sdk);
        Object.assign(result, await Production.castSpell({ step, io: { said: () => recentMessages(sdk, castFrom),
            xp: xpOf, wait: () => sdk.waitForTicks(1), bag: () => sdk.getInventory(), cast: (spell, target) => sdk.write.spellOnTarget(spell, target),
            loc: name => (sdk.getNearbyLocs?.({ radius: 12 }) ?? []).filter(l => l.name === name).sort((a, b) => (a.distance ?? 99) - (b.distance ?? 99))[0] ?? null,
            others,
            ground: () => (sdk.getGroundItems?.({ radius: 9 }) ?? []).sort((a, b) => (a.distance ?? 99) - (b.distance ?? 99))[0] ?? null,
            menu: () => { const items = sdk.getCreationMenu?.()?.items; return items?.length ? items.map(i => i.name) : null; },
            choose: name => actions.makeFromMenu(new RegExp("^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i"), step.casts),
            sure: () => { const d = sdk.getDialog?.(), yes = Production.sureOf(d) ?? (d?.kind === "options" ? (d.options ?? []).find(o => /^yes\b/i.test(String(o))) : null); if (yes) sdk.clickDialogByText(yes); return Boolean(yes); },
            ready: () => step.runes.every(r => inBag(r.name) >= r.count) && step.uses.every(u => (u.any ?? [u.name]).reduce((a, n) => a + inBag(n), 0) >= u.count) && Date.now() < sessionEnd0,
        } }));
        result.magicXp = xpOf() - xp0;
        if (step.k) places = Places.note(places, step.k, result.casts > 0, now);
    } else if (step.do === "cast") {
        // A spell from the spellbook, as a player clicks it: a teleport on itself (it lands far away), a combat spell on a weak monster
        // in view that nobody else fights, one cast at a time until the runes or the casts run out. Judged by Magic XP (Activity.verdict).
        const xpOf = () => sdk.getSkills().find(s => /^magic$/i.test(s.name))?.experience ?? 0;
        const xp0 = xpOf();
        const runesLeft = () => (step.runes ?? []).every(r => sdk.getInventory().filter(i => i.name === r.name).reduce((a, i) => a + (i.amount ?? i.count ?? 1), 0) >= r.count);
        result.casts = 0;
        if (step.teleport) {
            const from = sdk.getPlayer?.() ?? here;
            sdk.write.spellOnTarget(step.spell);
            for (let t = 0; t < 12 && !result.landed; t++) {
                await sdk.waitForTicks(1);
                const sure = Production.sureOf(sdk.getDialog?.());
                if (sure) { sdk.clickDialogByText(sure); continue; }
                const p = sdk.getPlayer?.() ?? {};
                if (p.x != null && Math.abs(p.x - from.x) + Math.abs(p.y - from.y) > 30) result.landed = { x: p.x, y: p.y, z: p.z ?? 0 };
            }
            if (result.landed) result.casts = 1;
        } else {
            const meIndex = sdk.getPlayer?.()?.index;
            // The nearest it can reach, not one it cast at for nothing: a man inside a Varrock shop is "I can't reach that!" (seen live:
            // a bot, three casts at the same man, no XP, every cycle).
            const castFailed = new Set();
            const pick = preferred => { const near = (sdk.getNearbyNpcs?.({ radius: 10 }) ?? [])
                .filter(n => (n.options ?? []).some(o => /^attack$/i.test(o)) && (n.hitpoints ?? 1) > 0 && !castFailed.has(n.index) && (n.interactingIndex == null || n.interactingIndex < 0 || n.interactingIndex === meIndex) && (n.combatLevel ?? 1) <= Math.max(5, myLevel) && (!step.targets || step.targets.includes(n.name)))
                .sort((a, b) => (a.distance ?? 99) - (b.distance ?? 99)).slice(0, 12);
                const current = preferred && near.find(n => n.index === preferred.index && n.name === preferred.name && n.id === preferred.id);
                if (current && Fighting.attackable(sdk, [current], true)) return current;
                return Fighting.attackable(sdk, near, true); };
            let target = null, missed = 0;
            // None in view: walk to the nearest spawn of monsters it may cast at (the wiki's map, World.monstersUpTo), as a player goes
            // to the chickens or the goblins to train; not in the Wilderness (unless the account goes there), not where casting found none
            // lately, not where something attacked it (seen live: Fresh 3 cast Wind Strike four times at nothing by Lumbridge).
            {
                const at = World.surface(sdk.getPlayer?.() ?? here);
                const mine = step.targets && new Set((world.methods("combat") ?? []).filter(m => m.kind === "fight" && (m.combatLevel ?? 999) <= Math.max(5, myLevel)).map(m => m.name));
                const spots = pick() ? [] : ((step.targets ? world.npcsNamed(step.targets.filter(n => mine.has(n)), at) : world.monstersUpTo?.(at, Math.max(5, myLevel))) ?? [])
                    .filter(a => (step.targets || a.distance <= 150) && (policy.wilderness || !WILD(a)) && !Places.avoid(places, Places.key("cast", a.x, a.y), now) && !Danger.dangerNear(places, a, Places, now));
                const found = await Production.toTarget({ spots, pick, wait: () => sdk.waitForTicks(1), walk: s => walkTile({ x: s.x, y: s.y, z: s.z ?? 0 }, 4, walkMs(s)), none: s => { places = Places.note(places, Places.key("cast", s.x, s.y), false, now); } });
                if (found.spot) { result.walk = found.walk; result.spot = found.spot.x + "," + found.spot.y; }
            }
            for (let n = 0; n < step.casts && runesLeft() && Date.now() < sessionEnd0; n++) {
                target = pick(target);
                if (!target) { result.noTarget = true; break; }
                casting.target = target.index;
                const before = xpOf();
                sdk.write.spellOnNpc(target.index, step.spell);
                for (let t = 0; t < 10 && xpOf() === before; t++) await sdk.waitForTicks(1);
                if (xpOf() > before) { result.casts += 1; missed = 0; } else { castFailed.add(target.index); target = null; if (++missed >= 3) { result.stuck = "no XP from 3 casts in a row"; break; } }
                await sdk.waitForTicks(2);
            }
            result.target = target?.name ?? null;
        }
        result.magicXp = xpOf() - xp0;
    } else if (step.do === "make") {
        // Production by the make menu: items together in the bag, or one used at a station, then the product from the menu.
        const rx = n => new RegExp("^" + String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
        const held = n => sdk.getInventory().filter(i => rx(n).test(i.name)).reduce((t, i) => t + (i.amount ?? 1), 0);
        const made = () => step.products.reduce((t, p) => t + held(p), 0);
        const start = made(), startInput = held(step.inputs[0].name);
        const skillXp = () => sdk.getSkills().find(s => String(s.name).toLowerCase() === step.skill)?.experience ?? 0;
        result.make = [];
        const together = {};
        if (step.station) result.walk = await walkTile(step.area, 3, walkMs(step.area));
        // Runecrafting behind ruins: in (the tiara worn: Enter; else the talisman used on them), Craft-rune at the altar, out by the portal.
        // Each move is checked by where the player stands (a teleport moves it far), and essence of any kind counts (`any`).
        if (step.how === "rune") {
            const essence = () => sdk.getInventory().filter(i => (step.inputs[0].any ?? [step.inputs[0].name]).some(n => rx(n).test(i.name))).length;
            const at = () => { const p = sdk.getPlayer(); return { x: p.x, y: p.y, z: p.z ?? 0 }; };
            const moved = async (from, ticks) => { for (let t = 0; t < ticks; t++) { await sdk.waitForTicks(1); const p = at(); if (Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y)) > 15 || p.z !== from.z) return true; } return false; };
            const essence0 = essence(), outside = at();
            const wearing = (sdk.getEquipment?.() ?? []).some(e => e && (step.entry.wear ?? []).some(w => rx(w).test(e.name)));
            const talisman = sdk.getInventory().find(i => (step.entry.use ?? []).some(u => rx(u).test(i.name)));
            const ruins = /^mysterious ruins$/i;
            const entered = wearing ? await actions.interactLoc(ruins, "Enter") : talisman ? await actions.useItemOnLoc(rx(talisman.name), ruins) : { success: false, message: "no talisman or tiara" };
            if (entered?.success === false || !(await moved(outside, 8))) result.make.push("could not enter the ruins: " + String(entered?.message ?? "no teleport").slice(0, 60));
            else {
                // An item used on the altar (step.useAt: a combination rune's elemental rune, an elemental amulet's gem), one use a batch:
                // again while the inputs last and each use takes some (an amulet is one a use), else Craft-rune once.
                const nearTo = is => Interaction.nearTo({ sdk, is, walk: (tile, tolerance) => walkTile(tile, tolerance, 60000) });
                await nearTo(l => l.id === step.altarId || /^altar$/i.test(l.name ?? ""));
                const altarLoc = () => (sdk.getNearbyLocs?.({ radius: 20 }) ?? []).find(l => l.id === step.altarId) ?? /^altar$/i;
                for (let use = 0; use < (step.useAt ? step.sets : 1); use++) {
                    const before = essence();
                    if (step.useAt && !step.inputs.every(i => held(i.name) >= i.count)) break;
                    const crafted = step.useAt ? await actions.useItemOnLoc(rx(step.useAt), altarLoc()) : await actions.interactLoc(/^altar$/i, "Craft-rune");
                    for (let t = 0; t < 10 && essence() === before; t++) await sdk.waitForTicks(1);
                    if (crafted?.success === false) { result.make.push("altar: " + String(crafted.message ?? "").slice(0, 60)); break; }
                    if (essence() === before || essence() === 0) break;
                }
                await nearTo(l => /^portal$/i.test(l.name ?? ""));
                const inside = at();
                const left = await actions.interactLoc(/^portal$/i, "Use");
                if (left?.success === false || !(await moved(inside, 8))) result.make.push("could not leave by the portal");
            }
            result.used = essence0 - essence();
        } else
        // An offering (step.repeat) is one click per item (Chaos altar: one bone each): as many tries as items, else three menu batches.
        for (let tries = 0; tries < (step.repeat ? step.sets + 2 : 3) && step.inputs.every(i => held(i.name) >= i.count); tries++) {
            const before = step.inputs.map(i => held(i.name)), xpBefore = skillXp();
            let used;
            if (step.how === "item") {
                // One item's own option (Clean a grimy herb), item by item, as a player clicks each.
                let clicked = 0;
                for (const item of sdk.getInventory().filter(i => rx(step.inputs[0].name).test(i.name)).slice(0, step.sets)) {
                    const at = (item.options ?? []).findIndex(o => o && rx(step.option).test(o));
                    sdk.useItem(item.slot, at >= 0 ? at + 1 : 1);
                    clicked += 1;
                    await sdk.waitForTicks(1);
                }
                used = clicked ? { success: true } : { success: false, message: "no " + step.inputs[0].name + " to " + step.option };
                // A refusal (Herblore before Druidic Ritual) leaves the herb grimy: the game's message says why.
                await sdk.waitForTicks(1);
                if (step.inputs.map(i => held(i.name)).every((n, i) => n === before[i])) break;
                continue;
            }
            const stationLoc = () => (sdk.getNearbyLocs?.({ radius: 5 }) ?? []).find(l => l.x === step.station.x && l.y === step.station.y && l.name === step.station.name) ?? null;
            if (step.how === "combine") used = await Production.combine({ step, memo: together, use: (a, b) => actions.useItemOnItem(rx(a), rx(b)), wait: () => sdk.waitForTicks(1), offered: () => sdk.getCreationMenu?.()?.items?.map(i => i.name) ?? null, started: () => Boolean(sdk.getCreationMenu?.()) || step.inputs.some((i, n) => held(i.name) !== before[n]) });
            // Jewellery (TSPS crafting_gold / silver_crafting, not a make menu): the SDK's craftJewelry uses the bar on the furnace and picks it.
            else if (step.jewellery) used = await actions.craftJewelry(rx(step.product), rx(step.useAt ?? (step.jewellery + " bar")), { component: step.component });
            else if (step.useAt) used = await Production.startAt({ name: step.station.name, use: () => actions.useItemOnLoc(rx(step.useAt), rx(step.station.name), { timeoutTicks: 20 }), wait: () => sdk.waitForTicks(1), spot: () => { const at = sdk.location(sdk.self()); return at.x + "," + at.y; },
                started: () => Boolean(sdk.getCreationMenu?.()) || step.inputs.some((i, n) => held(i.name) !== before[n]), approach: () => approach(step.station), otherSide: () => otherSide({ sdk, actions, plan, result, target: stationLoc() }) });
            // A station named by its id (an altar in the open, among other Altars): that loc, when in view.
            else if (step.locId != null) { const loc = (sdk.getNearbyLocs?.({ radius: 15 }) ?? []).find(l => l.id === step.locId); used = loc ? await actions.interactLoc(loc, step.option) : { success: false, message: "no " + step.station.name + " " + step.locId + " in view" }; }
            else used = await actions.interactLoc(rx(step.station.name), step.option);
            if (used && used.success === false) { result.make.push(String(used.message ?? "could not start").slice(0, 80)); break; }
            // A combination with one product makes it at once (live: arrow shafts and feathers, no menu); more than one opens the make menu.
            await sdk.waitForTicks(2);
            const offered = sdk.getCreationMenu?.();
            if (offered) {
                const menu = await actions.makeFromMenu(rx(Production.menuLabel(step.product, (offered.items ?? []).map(i => i.name), step.menu, step.inputs.map(i => i.name))), step.sets);
                if (!menu?.success) result.make.push(String(menu?.message ?? "no make menu").slice(0, 80));
            }
            let last = held(step.inputs[0].name), still = 0;
            // A batch from the menu goes on by itself (8 still ticks end it); an offering is one item a click (3).
            while (still < (step.repeat ? 3 : 8) && step.inputs.every(i => held(i.name) >= i.count)) { await sdk.waitForTicks(1); const n = held(step.inputs[0].name); still = n < last ? 0 : still + 1; last = n; }
            if (!Production.goesOn(step, { before, after: step.inputs.map(i => held(i.name)), xp: skillXp() - xpBefore })) break;
        }
        result.madeCount = made() - start;
        // A method with no product (Bury): what it used up.
        if (!step.products.length) result.used = startInput - held(step.inputs[0].name);
        if (step.k) places = Places.note(places, step.k, result.madeCount > 0, now);
    } else if (step.do === "use-on-loc") {
        // An item used on a placed loc (a quest's cauldron): walk there, use it, and see the product in the bag.
        result.walk = await walkTile({ x: step.at.x, y: step.at.y, z: step.at.z ?? 0 }, 3, walkMs(step.at));
        const useOn = item => actions.useItemOnLoc(Activity.exactly(item), Activity.exactly(step.loc), { timeoutTicks: 20 });
        let used = await useOn(step.item);
        // "I can't reach that!" behind a shut door the walk stopped at (seen live: Hazel at the Cauldron of Thunder, three times):
        const destination = sdk.findNearbyLoc?.(Activity.exactly(step.loc)) ?? step.tile;
        for (let d = 0; d < 3 && !used?.success && /can.t reach/i.test(String(used?.message ?? "")); d++) {
            const door = Places.blockingDoor(sdk.getNearbyLocs({ radius: 6 }), sdk.location(sdk.self()), destination, triedDoors);
            if (!door) break;
            if (/prison/i.test(String(door.name))) {
                triedDoors.add([door.x, door.y, door.z ?? 0].join(","));
                // A prison door guarded by suits of armour (Taverley Dungeon): each Open wakes a suit until none stands, then it opens. A
                // player clicks it again and again to get in before the suits reach them (the owner's tip; TSPS TaverleyDungeon.plugin.js),
                // and does not run from them on the way in (the watchdog lets a dash be).
                casting.dash = true;
                for (let c = 0; c < 4; c++) {
                    const shut = sdk.findNearbyLoc?.(/^(prison )?(door|gate)$/i, { radius: 6, option: "Open" });
                    if (!shut) break;
                    await actions.interactLoc(shut, "Open", { timeoutTicks: 4 }); await sdk.waitForTicks(1);
                    result.doors = [...(result.doors ?? []), shut.x + "," + shut.y];
                }
            } else if (!await openBarrier(destination)) break;
            used = await useOn(step.item);
        }
        // Everything else it brought for the loc, in the same trip (the other raw meats, one dash past the suits).
        if (used?.success !== false) for (const m of step.more ?? []) { await useOn(m.item); await sdk.waitForTicks(2); }
        casting.dash = false;
        for (let t = 0; t < 3 && !(step.products ?? []).some(n => sdk.getInventory().some(i => i.name === n)); t++) await sdk.waitForTicks(1);
        result.used = (step.products ?? []).some(n => sdk.getInventory().some(i => i.name === n)) ? "made " + step.products.join(", ") : String(used?.message ?? "nothing happened").slice(0, 80);
    } else if (step.do === "lap") {
        // Laps until the session ends or it must leave (Agility.runLaps; `laps`: as many as a diary task needs). Judged by Agility XP.
        const over = Agility.lapClock((step.sessionMinutes ?? 10) * 60000, Date.now, () => sessionEnd);
        const run = await Agility.runLaps(step, {
            pos: () => { try { const l = sdk.location(sdk.self()); return { x: l.x, y: l.y, z: l.z ?? 0 }; } catch { return null; } },
            near: () => sdk.getNearbyLocs?.({ radius: 20 }) ?? [],
            xp: () => sdk.getSkills().find(s => /^agility$/i.test(s.name))?.experience ?? 0,
            click: loc => sdk.write.interactLoc(loc.x, loc.y, loc.id, 1),
            wait: () => sdk.waitForTicks(1),
            moving: () => Boolean(sdk.forceMoving?.(sdk.self())),
            walk: margin => walkTile(step.area, margin, walkMs(step.area)),
            serial: () => lastSerial(sdk), said: since => recentMessages(sdk, since),
            stop: () => over() || danger.flee,
        });
        const { laps, lost, misses } = run;
        result.lapMisses = misses;
        if (run.walk !== undefined) result.walk = run.walk;
        result.lap = run.notes; result.laps = laps;
        // A course is remembered as failed only when it lost the way or got stuck there, not when the session ran out before a lap
        // (seen live: Lapper's course was "failed there lately" after steps that ended on the clock with no lap tried).
        places = Agility.rememberCourse(places, step.k, now, result.walk, laps, lost, misses);
    } else if (step.do === "interact") {
        // Click the method's option on its NPCs until the session ends, the bag fills or it must leave; judged by the skill's XP.
        result.walk = await walkTile(step.area, 4, walkMs(step.area));
        const re = new RegExp("^(" + step.targets.map(t => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")$", "i");
        const end = Date.now() + Math.min((step.sessionMinutes ?? 10) * 60000, sessionEnd - Date.now());
        let done = 0, run = { fails: 0, caught: 0 };
        result.interact = [];
        const since0 = lastSerial(sdk), besides = new Set(), cut = new Set(); // whom it went right up to, and whom it leaves alone
        while (Date.now() < end && sdk.getInventory().length < 28 && !danger.flee && !Interaction.givesUp(run)) {
            // Its coin pouches, opened as they pile up (Rewards.openPouches), or when the game says to empty them first.
            const said = World.gameSays(sdk, 3).some(m => (m.serial ?? 0) > since0 && /empty your coin pouches/i.test(m.text ?? ""));
            if (Rewards.openPouches({ inventory: sdk.getInventory(), persona, thieving: true, refused: said })) result.pouches = await openPouchesNow(sdk, false);
            const one = Interaction.oneOf(sdk.getNearbyNpcs?.({ radius: 15 }) ?? [], step, cut), who = one ?? re, asked = lastSerial(sdk);
            const carriedNow = () => sdk.getInventory().reduce((t, i) => t + (i.amount ?? i.count ?? 1), 0), had = carriedNow();
            const clicked = one === null ? { success: false, reason: "not_found", message: "none of its kind in view" } : /^pickpocket$/i.test(step.option) ? await actions.pickpocketNpc(who) : await actions.interactNpc(who, step.option);
            const r = Interaction.outOfReach(Interaction.picked(clicked, had, carriedNow()), cannotReach(sdk, asked));
            run = Interaction.tally(run, r);
            if (r?.success !== false) done += 1; else { if (result.interact.length < 3) result.interact.push(String(r?.message ?? r?.reason ?? "failed").slice(0, 60)); await sdk.waitForTicks(run.rest); }
            // Out of reach: right up to it (the walk opens the door in between), then another of its kind (method check 2026-12-25: Inga, indoors).
            const shut = r?.reason === "cant_reach" ? one ?? (sdk.getNearbyNpcs?.({ radius: 15 }) ?? []).filter(n => re.test(String(n.name ?? ""))).sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))[0] : null;
            if (shut && !besides.has(shut.index)) { besides.add(shut.index); await walkTile({ x: shut.x, y: shut.y, z: shut.z ?? sdk.location(sdk.self())?.z ?? 0 }, 1, 60000); continue; }
            if (shut) cut.add(shut.index);
            if (r?.reason === "not_found" || r?.reason === "cant_reach") await walkTile(step.area, 4, 60000);
        }
        result.interacted = done;
        places = Places.note(places, step.k, done > 0, now);
    } else if (step.do === "construct") {
        // Construction (Construction.next): buy a house from an estate agent; leave the house by its portal; or enter by the house portal
        // in building mode, Build the piece on its space and Remove it, again while the materials last (sdk.client.actions.buildFurniture,
        // removeFurniture), then out by the portal. Judged by Construction XP.
        const rx = n => new RegExp("^" + String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
        const inside = () => Construction.inHouse(sdk.location(sdk.self()));
        const saidSince = since => World.gameSays(sdk, 10).filter(m => (m.serial ?? 0) > since).map(m => m.text);
        const lastSerial = () => (sdk.getChat?.({ limit: 1 }) ?? []).at(-1)?.serial ?? 0;
        result.construct = [];
        const note = m => { if (result.construct.length < 6) result.construct.push(String(m).slice(0, 70)); };
        const leave = async () => {
            const up = await Construction.goUp({ sdk, actions });
            if (up !== "ok") note("up: " + up);
            // The exit portal is the only Portal inside.
            const r = await actions.interactLoc(/^portal$/i, "Enter", { timeoutTicks: 30 });
            for (let t = 0; t < 8 && inside(); t++) await sdk.waitForTicks(1);
            if (inside()) note("leave: " + String(r?.message ?? r?.reason ?? "still inside"));
            result.outOfHouse = !inside();
        };
        if (step.action === "buy-house") {
            result.walk = await walkTile(step.area, 4, walkMs(step.area));
            if (!result.walk || result.walk === "ok") {
                const since = lastSerial();
                const r = await actions.interactNpc(/^estate agent$/i, "Talk-to", { timeoutTicks: 30 });
                if (r?.success === false) note("talk: " + String(r.message ?? r.reason));
                else {
                    const d = await actions.navigateDialog?.(["How can I get a house?", "Yes please!"], { timeoutTicks: 30 });
                    if (d?.success === false) note("dialogue: " + String(d.message ?? d.reason));
                    for (let t = 0; t < 6 && !result.bought; t++) { await sdk.waitForTicks(1); result.bought = saidSince(since).some(l => /house portal/i.test(l)); }
                    await actions.dismissBlockingUI?.();
                }
            }
        } else if (step.action === "visit") {
            result.walk = await walkTile(step.area, 3, walkMs(step.area));
            if (!result.walk || result.walk === "ok") {
                const r = await actions.interactLoc(/^portal$/i, "Home", { timeoutTicks: 30 });
                for (let t = 0; t < 8 && !inside(); t++) await sdk.waitForTicks(1);
                if (!inside()) note("portal: " + String(r?.message ?? r?.reason ?? "did not get in"));
            }
        } else if (step.action === "leave") {
            if (inside()) await leave(); else result.outOfHouse = true;
        } else if (step.action === "sawmill") {
            // Planks: an operator's Buy-plank opens a make menu of logs; the log picked, All of them (the fee per plank is taken in coins).
            result.walk = await walkTile(step.area, 4, walkMs(step.area));
            if (!result.walk || result.walk === "ok") {
                const planks = () => sdk.getInventory().filter(i => rx(step.plank).test(i.name)).reduce((t, i) => t + (i.amount ?? 1), 0);
                const before = planks();
                const r = await actions.interactNpc(/^sawmill operator$/i, step.option ?? "Buy-plank", { timeoutTicks: 30 });
                if (r?.success === false) note("operator: " + String(r.message ?? r.reason));
                else {
                    const made = await actions.makeFromMenu(Construction.millLabel(step.menu), 28, { timeoutTicks: 30 });
                    if (made?.success === false) note("menu: " + String(made.message ?? made.reason));
                    for (let t = 0; t < 4 && planks() === before; t++) await sdk.waitForTicks(1);
                }
                result.planks = planks() - before;
            }
        } else if (typeof actions.buildFurniture !== "function" || (step.action === "build-room" && typeof actions.buildRoom !== "function")) {
            note("the player SDK has no " + (step.action === "build-room" ? "buildRoom" : "buildFurniture") + " (TSPS feat/sdk-skill-rows-farming-hunter)");
        } else {
            if (!inside()) {
                result.walk = await walkTile(step.area, 3, walkMs(step.area));
                if (!result.walk || result.walk === "ok") {
                    const since = lastSerial();
                    const r = await actions.interactLoc(/^portal$/i, "Build mode", { timeoutTicks: 30 });
                    for (let t = 0; t < 8 && !inside(); t++) await sdk.waitForTicks(1);
                    if (saidSince(since).some(l => /do not own a house/i.test(l))) { result.noHouse = true; note("no house"); }
                    else if (!inside()) note("portal: " + String(r?.message ?? r?.reason ?? "did not get in"));
                }
            }
            // What stands below the house: down first. A way down that is not there any more is built again.
            let down = "ok";
            if (inside() && step.down && step.action !== "dig") {
                down = await Construction.goDown({ sdk, actions, down: step.down });
                if (down !== "ok") { note("down: " + down); if (/^no .* in the house$/.test(down)) result.stairsGone = step.down.piece; }
            }
            // The first room under the way down, by its own question.
            if (step.action === "dig" && inside()) {
                const dug = await Construction.goDown({ sdk, actions, down: step.down, dig: true });
                if (dug === "ok") result.roomBuilt = step.room.name;
                else { note("dig: " + dug + (sdk.getDialog?.()?.text ? ", " + sdk.getDialog().text : "")); await actions.dismissBlockingUI?.(); if (/^no .* in the house$/.test(dug)) result.stairsGone = step.down.piece; }
            }
            // The way down stays: no Remove after it. One that stands from before counts.
            if (step.action === "build-stairs" && inside()) {
                const r = await Construction.buildPiece({ actions, step }), stands = () => Boolean(sdk.findNearbyLoc?.(rx(step.method), { radius: 60 }));
                if (r?.success === false && !stands()) note("build: " + String(r.message ?? r.reason)); else result.stairsBuilt = step.method;
            }
            // A new room through a doorway (sdk.client.actions.buildRoom): the game's refusal (level, coins, the house's size) is remembered.
            if (step.action === "build-room") {
                if (inside() && down === "ok" && Construction.roomStands(step, sdk.getNearbyLocs?.({ radius: 60 }) ?? [])) result.roomBuilt = step.room.name;
                else if (inside() && down === "ok") {
                    const r = await actions.buildRoom(step.room.id, { timeoutTicks: 20 });
                    if (r?.success === false) { note("room: " + String(r.message ?? r.reason)); if (r.reason === "refused") result.roomRefused = String(r.message ?? "refused"); }
                    else result.roomBuilt = step.room.name;
                }
            }
            // A room step builds no furniture this time.
            const sets = ["build-room", "dig", "build-stairs"].includes(step.action) || down !== "ok" ? 0 : Math.max(1, step.sets ?? 1);
            let built = 0, swapped = false;
            const buildOnce = () => Construction.buildPiece({ sdk, actions, step });
            for (let n = 0; n < sets && inside() && !danger.flee; n++) {
                let r = await buildOnce();
                // Every space taken (a piece left from an earlier visit): that piece comes out first, as a player clears the space.
                if (r?.reason === "no_space") {
                    // (Or one of the pieces it is made from, left half way.)
                    const old = Construction.standing(step, sdk.getNearbyLocs?.({ radius: 60 }) ?? []);
                    if (old && (await actions.removeFurniture(old.loc, { timeoutTicks: 20 }))?.success !== false) { swapped = old.other; r = await buildOnce(); }
                }
                if (r?.success === false) { const box = sdk.getDialog?.()?.text; note("build: " + String(r.message ?? r.reason) + (box ? ", " + box : "")); await actions.dismissBlockingUI?.(); break; }
                built += 1;
                // In place of another piece, the last stays: it may be the way out (the oubliette's ladder).
                if (swapped && n === sets - 1) break;
                const out = await actions.removeFurniture(r.built, { timeoutTicks: 20 });
                if (out?.success === false) { note("remove: " + String(out.message ?? out.reason)); break; }
            }
            result.built = built;
            // Out of materials: out by the portal now, to the bank or the shop.
            const held = Construction.setsHeld({ holds: n => ({ worn: 0, carried: sdk.getInventory().filter(i => rx(n).test(i.name)).reduce((t, i) => t + (i.amount ?? 1), 0), banked: 0 }), has: () => false }, { inputs: step.inputs ?? [] });
            if (inside() && held < 1 && !["build-room", "dig", "build-stairs"].includes(step.action)) await leave();
        }
    } else if (step.do === "farm" && step.action === "raise") {
        // Raising a sapling (Farming.raiseStep): water the seedling or sow the seed from the bag; fill an empty plant pot at its patch
        // (raked first: TSPS fills a pot only from an empty, weeded patch). Judged by the next item of the chain appearing in the bag.
        const rx = n => new RegExp("^" + String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
        const count = n => sdk.getInventory().filter(i => rx(n).test(i.name)).reduce((t, i) => t + (i.amount ?? 1), 0);
        const want = step.stage === "fill" ? step.filled : null;
        if (step.stage === "fill") {
            result.walk = await walkTile(step.area, 3, walkMs(step.area));
            const p = step.patch;
            const patchLoc = () => (sdk.getNearbyLocs?.({ radius: 12 }) ?? []).filter(l => Math.max(Math.abs(l.x - p.x), Math.abs(l.y - p.y)) <= 1).sort((a, b) => (b.id === p.id) - (a.id === p.id))[0] ?? null;
            for (let n = 0; n < 4 && (!result.walk || result.walk === "ok"); n++) {
                const loc = patchLoc();
                if (!loc) { result.raised = "no patch in view"; break; }
                if ((loc.options ?? []).some(o => /^rake$/i.test(o))) { await actions.interactLoc(loc, "Rake"); for (let t = 0; t < 25 && (patchLoc()?.options ?? []).some(o => /^rake$/i.test(o)); t++) await sdk.waitForTicks(1); continue; }
                const before = count(want);
                const r = await actions.useItemOnLoc(rx(step.pot), loc);
                for (let t = 0; t < 6 && count(want) === before; t++) await sdk.waitForTicks(1);
                result.raised = count(want) > before ? "filled a plant pot" : "fill: " + String(r?.message ?? r?.reason ?? "the pot stayed empty").slice(0, 60);
                break;
            }
        } else {
            const [a, b] = step.use;
            const before = count(a);
            const r = await actions.useItemOnItem(rx(a), rx(b));
            for (let t = 0; t < 6 && count(a) === before; t++) await sdk.waitForTicks(1);
            result.raised = count(a) < before ? (step.stage === "sow" ? "sowed " + a : "watered " + a) : step.stage + ": " + String(r?.message ?? r?.reason ?? "nothing happened").slice(0, 60);
        }
    } else if (step.do === "farm") {
        // At a patch: rake the weeds, plant the seed, harvest or pick a grown crop (and plant again), clear a dead one, or see it still
        // growing and come back later (Farming.atPatch, from the patch's look as the client shows it). Its planted patches are its memory.
        result.walk = await walkTile(step.area, 3, walkMs(step.area));
        let farm = Farming.pruned(life?.farm ?? {}, Date.now());
        const p = step.patch;
        const seedRe = step.seed ? new RegExp("^" + String(step.seed).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i") : null;
        const seedsHeld = () => seedRe ? sdk.getInventory().filter(i => seedRe.test(i.name)).reduce((t, i) => t + (i.amount ?? 1), 0) : 0;
        const patchLoc = () => Farming.patchLoc(sdk.getNearbyLocs?.({ radius: 12 }) ?? [], p, sdk.getPlayer());
        const lookChanged = async (before, ticks) => { for (let t = 0; t < ticks; t++) { await sdk.waitForTicks(1); const now2 = patchLoc(); if (!now2 || now2.id !== before?.id || String(now2.options) !== String(before?.options)) return true; } return false; };
        result.farmed = [];
        if (!result.walk || result.walk === "ok") for (let n = 0; n < 12 && !danger.flee; n++) {
            const loc = patchLoc(), what = Farming.atPatch(loc, p);
            if (sdk.getInventory().length >= 28 && Farming.needsRoom(what.do)) { result.farmed.push("no room in the bag"); break; }
            if (what.do === "lost") { result.farmed.push("no patch in view"); farm = Farming.looked(farm, p.id, Date.now(), "lost"); break; }
            if (what.do === "wait") { result.farmed.push("wait: " + what.why); result.waiting = what.why; farm = Farming.looked(farm, p.id, Date.now(), what.why); break; }
            if (what.do === "plant") {
                if (!seedRe || seedsHeld() < (step.count ?? 1)) { result.farmed.push("empty, no seeds"); farm = Farming.looked(farm, p.id, Date.now(), "harvested"); break; }
                // A vine patch is treated first; one treated already keeps the saltpetre.
                if (step.treat && sdk.getInventory().some(i => i.name === step.treat)) { await actions.useItemOnLoc(Activity.exactly(step.treat), loc); await sdk.waitForTicks(3); }
                const before = seedsHeld();
                const r = await actions.useItemOnLoc(seedRe, loc);
                for (let t = 0; t < 6 && seedsHeld() === before; t++) await sdk.waitForTicks(1);
                if (seedsHeld() < before) { result.planted = true; result.farmed.push("planted " + step.seed); farm = Farming.planted(Farming.looked(farm, p.id, Date.now(), "harvested"), p, step.method, Date.now()); }
                else result.farmed.push("plant: " + String(r?.message ?? "the seed did not go in").slice(0, 60));
                break;
            }
            // Rake, Harvest, Pick, Clear: one click, then wait while it works (the look changes, or the bag stops filling).
            const r = await actions.interactLoc(loc, what.do);
            if (r?.success === false) { result.farmed.push(what.do + ": " + String(r.message ?? r.reason ?? "failed").slice(0, 60)); break; }
            const bag0 = sdk.getInventory().length;
            await lookChanged(loc, what.do === "Rake" ? 25 : 40);
            result.farmed.push(what.do);
            // A tree's or bush's health checked: it stays its own (fruit, berries, the axe next). Picked, harvested, dug up or cleared: free.
            if (/^(harvest|pick(-[a-z]+)?)$/i.test(what.do)) farm = Farming.looked(farm, p.id, Date.now(), "harvested");
            if (/^(clear|dig-up|dig)$/i.test(what.do)) farm = Farming.looked(farm, p.id, Date.now(), "cleared");
            if (what.do === "Check-health") { result.checked = true; farm = Farming.looked(farm, p.id, Date.now(), "checked"); }
            if (sdk.getInventory().length >= 28 && sdk.getInventory().length > bag0) break;
        }
        result.farm = farm;
    } else if (step.do === "trap") {
        // Lay traps among the creatures, up to the level's limit (Hunter.trapLimit), then click what each shows (Hunter.react: Check a catch,
        // Dismantle one that fell, Take one lying on the ground) until the session ends, the bag fills or it must leave; judged by Hunter XP.
        result.walk = await walkTile(step.area, 4, walkMs(step.area));
        const toolRe = new RegExp("^" + String(step.tool).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
        const end = Date.now() + Math.min((step.sessionMinutes ?? 10) * 60000, sessionEnd - Date.now());
        const laid = [];
        let caught = 0, layCount = 0, fails = 0;
        result.trap = [];
        const note = m => { if (result.trap.length < 4) result.trap.push(String(m).slice(0, 60)); };
        const hunterXp = () => sdk.getSkills().find(sk => /^hunter$/i.test(sk.name))?.experience ?? 0;
        // A trap set on the map (Hunter.isSiteTrap: a deadfall's Boulder, a net trap's Young tree): set it on the nearest free site with
        // the row's option (the game takes the logs, net trap or banana), then Check a catch, Dismantle one that fell, set again.
        const inputsLeft = () => (step.inputs ?? []).every(i => sdk.getInventory().some(it => (i.any ?? [i.name]).some(n => new RegExp("^" + String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i").test(it.name))));
        if (step.site) for (const spare of Hunter.surplus({ inputs: step.inputs, bag: sdk.getInventory() })) { sdk.useItem(spare.slot, "Drop"); await sdk.waitForTicks(1); }
        while (step.site && !Hunter.enough(step, sdk.getInventory()) && (!result.walk || result.walk === "ok") && Date.now() < end && sdk.getInventory().length < 27 && !danger.flee && fails < 6) {
            const seen = () => sdk.getNearbyLocs?.({ radius: 12 }) ?? [];
            for (const a of Hunter.reactSite({ laid, locs: seen(), option: step.option })) {
                const i = laid.findIndex(t => t.x === a.x && t.y === a.y);
                if (a.click === "Forget") { laid.splice(i, 1); continue; }
                const xp0 = hunterXp();
                const r = await actions.interactLoc(a.loc, a.click, { timeoutTicks: 20 });
                if (r?.success === false) { fails += 1; note(a.click + ": " + (r.message ?? r.reason ?? "failed")); await sdk.waitForTicks(2); continue; }
                laid.splice(i, 1);
                await sdk.waitForTicks(3);
                if (hunterXp() > xp0) caught += 1;
            }
            const free = laid.length < step.limit && inputsLeft() ? Hunter.siteFor({ locs: seen(), sites: step.sites, option: step.option, laid, here: sdk.location(sdk.self()) }) : null;
            if (free) {
                const r = await actions.interactLoc(free, step.option, { timeoutTicks: 20 });
                await sdk.waitForTicks(4);
                const now2 = seen().find(l => l.x === free.x && l.y === free.y);
                // Set: the site shows another loc now (the trap), not the setting option.
                if (r?.success !== false && now2 && now2.id !== free.id) { laid.push({ x: free.x, y: free.y, id: now2.id }); layCount += 1; fails = 0; }
                else { fails += 1; note(step.option + ": " + String(r?.message ?? r?.reason ?? "nothing set at " + free.x + "," + free.y).slice(0, 50)); }
                continue;
            }
            if (!laid.length && !inputsLeft()) { note("nothing left to set a trap with"); break; }
            if (!laid.length && !free) { note("no free " + (step.targets?.[0] ?? "") + " trap site in view"); fails += 1; }
            await sdk.waitForTicks(3);
        }
        if (step.site) {
            // Before it goes: a catch checked, a fallen one dismantled; one still set is left (it collapses by itself, as a player's does).
            for (const a of Hunter.reactSite({ laid, locs: sdk.getNearbyLocs?.({ radius: 12 }) ?? [], option: step.option })) if (a.loc) await actions.interactLoc(a.loc, a.click, { timeoutTicks: 20 });
            laid.length = 0;
        }
        while (!step.site && !Hunter.enough(step, sdk.getInventory()) && (!result.walk || result.walk === "ok") && Date.now() < end && sdk.getInventory().length < 27 && !danger.flee && fails < 6) {
            for (const a of Hunter.react({ laid, locs: sdk.getNearbyLocs?.({ radius: 12 }) ?? [], ground: sdk.getGroundItems?.({ radius: 12 }) ?? [], tool: step.tool })) {
                const i = laid.findIndex(t => t.x === a.x && t.y === a.y);
                if (a.click === "Forget") { laid.splice(i, 1); continue; }
                const xp0 = hunterXp();
                const r = a.click === "Take" ? await actions.pickupItem(toolRe) : await actions.interactLoc(a.loc, a.click);
                if (r?.success === false) { fails += 1; note(a.click + ": " + (r.message ?? r.reason ?? "failed")); await sdk.waitForTicks(2); continue; }
                laid.splice(i, 1);
                await sdk.waitForTicks(3);
                if (hunterXp() > xp0) caught += 1;
            }
            // Room for another trap: lay it where it stands, or on the nearest free tile (Hunter.layTile), with the item's Lay option.
            const trapItem = sdk.getInventory().find(it => toolRe.test(it.name)), slot = trapItem?.slot;
            if (laid.length < step.limit && slot != null) {
                const me = sdk.location(sdk.self());
                const tile = Hunter.layTile(me, laid, tileBlocked);
                if (!tile) { note("no free tile to lay on"); fails += 1; await sdk.waitForTicks(2); continue; }
                if (tile.x !== me.x || tile.y !== me.y) await run("walk_to", { tile, tolerance: 0, run: false }, 15000);
                const at = sdk.location(sdk.self());
                const layAt = (trapItem.options ?? []).findIndex(o => o && /^lay$/i.test(o));
                if (layAt < 0) { note(step.tool + " shows no Lay option"); break; }
                sdk.useItem(slot, layAt + 1);
                await sdk.waitForTicks(5);
                const loc = (sdk.getNearbyLocs?.({ radius: 1 }) ?? []).find(l => l.x === at.x && l.y === at.y && toolRe.test(l.name ?? ""));
                if (loc) { laid.push({ x: at.x, y: at.y, id: loc.id }); layCount += 1; fails = 0; }
                else { fails += 1; note("Lay: no " + step.tool + " set at " + at.x + "," + at.y); }
                continue;
            }
            if (!laid.length && slot == null) { note("no " + step.tool + " left"); break; }
            await sdk.waitForTicks(3);
        }
        // Its traps are not left on the ground when it goes: each is dismantled or checked, as a player picks them up before leaving.
        for (const a of Hunter.react({ laid, locs: sdk.getNearbyLocs?.({ radius: 12 }) ?? [], ground: sdk.getGroundItems?.({ radius: 12 }) ?? [], tool: step.tool })) {
            if (a.click === "Forget") continue;
            const still = a.loc && a.click === "Check" ? a.loc : (sdk.getNearbyLocs?.({ radius: 12 }) ?? []).find(l => l.x === a.x && l.y === a.y && toolRe.test(l.name ?? ""));
            if (a.click === "Take") await actions.pickupItem(toolRe); else if (still) await actions.interactLoc(still, a.click === "Check" ? "Check" : "Dismantle");
        }
        for (const t of laid) {
            const loc = (sdk.getNearbyLocs?.({ radius: 12 }) ?? []).find(l => l.x === t.x && l.y === t.y && toolRe.test(l.name ?? ""));
            if (loc && (loc.options ?? []).some(o => /^dismantle$/i.test(o))) await actions.interactLoc(loc, "Dismantle");
        }
        result.caught = caught;
        result.laid = layCount;
        places = Places.note(places, step.k, caught > 0, now);
    } else if (step.do === "fletch") {
        // The SDK's fletching action (knife on the logs, the product from the make menu), then wait while the logs go down.
        const logRe = Activity.exactly(step.log);
        const logs = () => sdk.getInventory().filter(i => logRe.test(i.name)).length;
        const productRe = new RegExp("^" + step.product.replace(/[()]/g, "\\$&") + "s?$", "i");
        result.fletch = [];
        // Only while the logs make one more (`per`: two oak logs a shield), or the menu has no such product and the click throws.
        const per = step.per ?? 1;
        for (let tries = 0; tries < 3 && logs() >= per; tries++) {
            const start = logs();
            const made = await actions.fletchLogs(productRe, logRe);
            if (!made?.success) { result.fletch.push(String(made?.message ?? "could not fletch").slice(0, 80)); if (logs() === start) break; }
            let last = logs(), still = 0;
            while (still < 8 && logs() >= per) { await sdk.waitForTicks(1); const n = logs(); still = n < last ? 0 : still + 1; last = n; }
            if (logs() === start) continue;
        }
        if (!result.fletch.length) result.fletch = logs() + " " + step.log + " left";
    } else if (step.do === "burn") {
        // Light the logs one by one with the tinderbox where it stands (the game steps the player aside after each fire). Where a fire
        // cannot be lit (one already there, an object, a bank floor), it first looks (sdk.fireTileClear) and stands on the nearest free tile
        // (Gathering.fireSpot); a tile that looked clear and still refused is remembered. Three failures in a row end the step.
        const logRe = new RegExp("^(" + step.logs.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")$", "i");
        const logsLeft = () => sdk.getInventory().filter(i => logRe.test(i.name)).length;
        // A burn that counts only in a place (a diary task): go there first.
        if (step.at) result.walk = await walkTile({ x: step.at.x, y: step.at.y, z: step.at.z ?? 0 }, 3, walkMs(step.at));
        result.burn = [];
        let misses = 0, lit = 0;
        const tried = new Set(), key = t => t.x + "," + t.y;
        for (let i = 0; i < 40 && logsLeft() > 0 && misses < 3; i++) {
            // Look before lighting: a tile with a fire, an object or a bank floor on it is passed over for the nearest free one.
            const stand = sdk.location(sdk.self());
            if (!fireClear(stand)) {
                const spot = Gathering.fireSpot(stand, fireClear, { skip: t => tried.has(key(t)) || tileBlocked(t) });
                if (!spot) { result.burn.push("no free tile"); break; }
                tried.add(key(spot));
                await run("walk_to", { tile: spot, tolerance: 0, run: false }, 20000);
                const now = sdk.location(sdk.self());
                if (now.x !== spot.x || now.y !== spot.y) { misses += 1; result.burn.push("could not stand at " + key(spot)); continue; }
            }
            const done = await actions.burnLogs(logRe, { timeoutTicks: 20 });
            if (done?.success) { lit += 1; misses = 0; await sdk.waitForTicks(2); continue; }
            misses += 1;
            result.burn.push(String(done?.message ?? "not lit").slice(0, 60));
            // It looked clear and still would not light: remember the tile and try the next free one.
            const at = sdk.location(sdk.self());
            tried.add(key(at));
            const next = Gathering.fireSpot(at, fireClear, { skip: t => tried.has(key(t)) || tileBlocked(t) });
            if (next) { tried.add(key(next)); await run("walk_to", { tile: next, tolerance: 0, run: false }, 20000); }
        }
        result.lit = lit;
    } else if (step.do === "cook") {
        // The nearest range it may use (the map's, Cooking.rangesToTry), walk there, use each raw fish on it and choose it in the make menu; then drop
        // what burnt, as a player clears the inventory. Whether it worked is judged by the cooked count and Cooking XP (Activity.verdict).
        const questDone = name => { try { return Boolean(sdk.questComplete(sdk.self(), name)); } catch { return false; } };
        const ranges = await byRoute(plan, Cooking.rangesToTry({ here, questDone, places, now, sites: (() => { try { return world.sites(Cooking.RANGE_NAMES, here, 12, { anyFloor: true }) ?? []; } catch { return []; } })() }).slice(0, 3), poss.coins.carried);
        let range = ranges[0] ?? null;
        if (!range) result.rangeSearch = { candidates: ranges.dropped?.length ?? 0, dropped: (ranges.dropped ?? []).slice(0, 3) };
        // With a tinderbox and logs and no range close by, light a fire where it stands and cook on that (Cooking.useFire).
        if (Cooking.useFire({ here, range, carried: inv.map(i => i.name) })) {
            const stand = sdk.location(sdk.self());
            const spot = fireClear(stand) ? null : Gathering.fireSpot(stand, fireClear, { skip: tileBlocked });
            if (spot) await run("walk_to", { tile: spot, tolerance: 0, run: false }, 20000);
            const lit = await actions.burnLogs(/^(logs|oak logs|willow logs)$/i, { timeoutTicks: 20 });
            result.fire = lit?.success ? "lit" : String(lit?.message ?? "not lit").slice(0, 60);
            if (lit?.success) { await sdk.waitForTicks(2); const by = spot ?? stand; range = { name: "fire", fire: true, x: by.x, y: by.y, z: by.z ?? 0 }; }
        }
        result.cookAt = range ? { name: range.name, x: range.x, y: range.y } : null;
        if (range) {
            if (!range.fire) result.walk = await walkTile({ x: range.x, y: range.y, z: range.z }, 3, walkMs({ x: range.x, y: range.y, z: range.z }));
            result.cook = [];
            // Use the raw fish on the range; answer the make menu if it opens (it may not, when a batch is already going); then wait while
            // the raw fish go down, as a player watches the batch finish. Judged afterwards by the cooked count and Cooking XP.
            const startRaw = {};
            const rawBefore = name => startRaw[name] ??= rawCount(name);
            const rawCount = name => sdk.getInventory().filter(i => Activity.exactly(name).test(i.name)).reduce((n, i) => n + (i.amount ?? i.count ?? 1), 0);
            const rawTotal = () => step.raw.reduce((n, name) => n + rawCount(name), 0);
            const rawAtStart = rawTotal();
            let approached = false;
            for (const rawName of step.raw) {
                for (let tries = 0; tries < 4 && rawCount(rawName) > 0; tries++) {
                    startRaw[rawName] = rawCount(rawName);
                    const since = lastSerial(sdk);
                    const useIt = () => actions.useItemOnLoc(Activity.exactly(rawName), range.fire ? /^fire$/i : /^(range|cooking range|stove)$/i, { timeoutTicks: 20 });
                    let used = await useIt();
                    // "I can't reach that!": the range is indoors and the walk stopped outside its wall (seen live: Hazel, five ranges, no
                    // shrimp cooked; from the street the SDK's walk to the tile beside the range opens the door and the use works). Each free
                    // side in turn, as a player walks round (Danger.besideGrave's order), then use it again.
                    if (!used?.success && !range.fire && /can't reach/i.test(String(used?.message ?? used?.reason ?? ""))) {
                        result.beside = [];
                        for (const side of Danger.besideGrave(range, sdk.getPlayer?.() ?? here, tileBlocked).slice(0, 4)) {
                            const w = await actions.walkTo(side.x, side.y, 0, { z: side.z ?? range.z ?? 0, run: true });
                            if (w?.success === false) continue;
                            result.beside.push(side.x + "," + side.y);
                            used = await useIt();
                            if (used?.success || !/can't reach/i.test(String(used?.message ?? used?.reason ?? ""))) break;
                        }
                    }
                    if (!used?.success) { result.cook.push(rawName + ": " + (used?.message ?? "could not use")); break; }
                    // The SDK's make-menu action; no menu and nothing cooking: a wall or door between it and the range (the Leptoc mansion
                    // range from its garden). Walk to the range with the SDK's walk (approach: the planner opens the house's doors) and use it again.
                    const made = await actions.makeFromMenu(rawName, 28);
                    if (!made?.success && rawCount(rawName) === rawBefore(rawName)) {
                        result.cook.push(rawName + ": " + String(made?.message ?? "no menu").slice(0, 50) + (cannotReach(sdk, since) ? "; cannot reach" : ""));
                        if (!approached && (approached = true) && await approach(range)) continue;
                        break;
                    }
                    let last = rawCount(rawName), still = 0;
                    while (still < 6 && rawCount(rawName) > 0) { await sdk.waitForTicks(1); const n = rawCount(rawName); still = n < last ? 0 : still + 1; last = n; }
                    result.cook.push(rawName + ": " + rawCount(rawName) + " left");
                }
            }
            // The range worked when raw fish went into it (cooked or burnt), not when cooked fish happen to be carried from before.
            if (!range.fire) places = Places.note(places, Places.key("range", range.x, range.y), rawTotal() < rawAtStart, now);
            result.burnt = sdk.getInventory().filter(i => Cooking.isBurnt(i.name)).length;
            for (const burnt of [...new Set(sdk.getInventory().filter(i => Cooking.isBurnt(i.name)).map(i => i.name))]) {
                try { await actions.dropItem(Activity.exactly(burnt), "all"); } catch { /* dropped what it could */ }
            }
        }
    } else if (step.do === "withdraw" && step.from === "bank") {
        // A tool left in its own bank: walk to a bank, open it, take one of each (a stack of a consumable), close it.
        const bank = await toBank();
        if (bank.opened) {
            result.withdraw = [];
            // A batch (a bag of raw fish to cook) wants the whole bag: what it carries from before goes in first, the tools and quest
            // items staying (Inventory.guard). Without this it took 1 of 22 and cooked one fish a trip (seen live: a bot, 27 items).
            if (step.batch || step.clear) {
                const taking = new Set(step.items.map(n => String(n).toLowerCase()));
                const carried = sdk.getInventory().map(i => i.name).filter(n => n && !taking.has(String(n).toLowerCase())
                    && !(step.foodWant && (Food.isFood(n) || /^raw /i.test(n))));
                const clear = Inventory.readyFor("gather", { carried, keepFor: 0, keep: step.keeps ?? [], bank: true, ...invRules });
                for (const name of clear?.items ?? []) await actions.depositItem(new RegExp("^" + String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i"), clear.amounts?.[name] ?? -1);
                if (clear) result.deposited = clear.items;
            }
            const aside = Questing.foodAside(step, { bag: sdk.getInventory(), needed: helperItems?.all, made: life?.questLog?.[step.quest]?.made, stacks: n => { try { return world.item(world.itemId(n))?.stackable === true; } catch { return false; } } });
            for (const [name, n] of Object.entries(aside)) await actions.depositItem(Activity.exactly(name), n);
            for (const name of step.items) {
                const amount = step.amounts?.[name] ?? (Life.FISHING.some(f => f.consumes?.[name]) ? (step.amount ?? 100) : 1);
                const { reply: took, gained } = await Activity.received(sdk, name, () => actions.withdrawItem(new RegExp("^" + String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i"), amount));
                result.withdrawn = (result.withdrawn ?? 0) + gained;
                result.withdraw.push(name + ": " + (gained ? "ok" : took?.success ? "inventory unchanged" : took?.message ?? "failed"));
            }
            if (!step.items.some(n => /^coins$/i.test(n))) await bankCash();
            await sdk.waitForTicks(1);
            result.bankSnapshot = remember(possessions({ bankOpen: true, bank: sdk.getBankItems() }), sdk.worldCycle?.());
            await actions.closeBank();
        }
    } else if (step.do === "withdraw") {
        // The group storage: nothing here plays it yet, so none is planned (Life.next `groupStorage`). The SDK has the clicks
        // (actions.openGroupStorage, withdrawFromGroupStorage, saveGroupStorage); the trip waits for a check on a real group.
        result.withdraw = "not implemented yet: the group storage trip";
    } else if (step.do === "drop") {
        for (const name of step.items) { try { await actions.dropItem?.(Activity.exactly(name), step.amounts?.[name] ?? "all"); } catch (error) { result.drop = String(error?.message ?? error).slice(0, 80); } }
    } else if (step.do === "browse") {
        // Open a shop (a diary's "browse"): the nearest keeper of it the map shows, its Trade option, then close it again.
        const keepers = await byRoute(plan, nearestKeepers(sdk, step.keepers, here, places, now, "browse", policy.wilderness, undefined, { shop: step.shop }).map(e => ({ ...e, x: e.at.x, y: e.at.y, z: e.at.z })), coinsHeld(sdk));
        result.keepers = keepers.map(k => k.keeper + "@" + k.at.x + "," + k.at.y);
        for (const { keeper, at } of keepers.slice(0, 2)) {
            result.walk = await walkTile({ x: at.x, y: at.y, z: at.z ?? 0 }, 2, walkMs({ x: at.x, y: at.y, z: at.z ?? 0 }));
            const opened = await actions.openShop(Activity.exactly(keeper));
            places = Places.keeperSeen(places, keeper, at, opened, now);
            result.shop = opened?.success ? "opened " + (sdk.getShop()?.name ?? step.shop) : String(opened?.message ?? "did not open").slice(0, 60);
            if (opened?.success) { await sdk.waitForTicks(2); await actions.closeShop(); break; }
        }
    } else if (step.do === "fish") {
        const spotKey = s => Places.key("spot", s.x, s.y, step.spot + ":" + (s.z ?? 0));
        const spots = Places.byDistanceAndMemory(((step.npcIds ? World.clusters(sdk, "ids", step.npcIds.map(String), World.surface(here)) : World.clusters(sdk, "fishingSpots", [step.spot], World.surface(here))) ?? []).filter(s => (policy.wilderness || !WILD(s)) && !Places.unsafeApproach(places, here, s, now) && !Places.avoid(places, spotKey(s), now) && !Places.gatedNear(places, s.x, s.y, now)),
            spotKey, World.surface(here), places, now);
        // A spot behind a requirement it lacks (the Fishing Platform's boat, a quest's) is gated and the next one taken, as gathering does
        // (owner, 2026-12-20: Roofer walked round upstairs in Ardougne's houses, cycle after cycle, toward the platform's net spots).
        const chosen = await reachableSpot(plan, spots), spot = chosen.spot;
        for (const s of chosen.gated) { places = Places.gate(places, s.x, s.y, now); (result.gated ??= []).push(s.x + "," + s.y); }
        for (const s of chosen.missed) { places = Places.note(places, spotKey(s), false, now); (result.missed ??= []).push(s.x + "," + s.y); }
        if (chosen.shore) result.shore = chosen.shore;
        result.spot = spot ? { x: spot.x, y: spot.y } : null;
        if (spot) {
            // Walk to the spot, then click the option the spot itself shows for this method (spots name their options differently: "Small Net", "Net").
            // The spot's own floor, not the one it stands on (seen live: a bot in the castle bank, floor 2, searched for routes to
            // the swamp's spots on floor 2, 26 times, 503 s).
            const spotZ = spot.z ?? 0;
            result.walk = result.shore ? await walkTile(result.shore, 1, walkMs(result.shore)) : await walkTile({ x: spot.x, y: spot.y, z: spotZ }, 3, walkMs({ x: spot.x, y: spot.y, z: spotZ }));
            // A spot's centre is often water: stand on the shore beside it instead (a few planner checks, only after the walk failed).
            if (!result.shore && result.walk.startsWith("failed") && !/danger|leaving|needs:/.test(result.walk)) {
                const shore = await shoreBeside(plan, spot, spotZ);
                if (shore) { result.shore = shore; result.walk = await walkTile(shore, 1, walkMs(shore)); }
            }
            const near = sdk.getNearbyNpcs?.({ radius: 15 })?.filter(n => /^(?:rod )?fishing spot$/i.test(n.name)) ?? [];
            // Infernal eels burn bare hands: the row's gloves go on, any one it carries.
            const glove = Gathering.toWear(step, sdk.getEquipment?.(), sdk.getInventory());
            if (glove) result.wore = (await actions.equipItem(Activity.exactly(glove)))?.success ? glove : glove + ": not worn";
            const method = Life.FISHING.find(f => f.name === step.method);
            const spotTool = step.spotTool ?? method?.spotTool;
            const wanted = step.spotTool || step.asked ? new RegExp("^" + step.option + "$", "i") : method?.options ?? new RegExp(step.option, "i");
            const shown = [...new Set(near.flatMap(n => n.options ?? []))].find(o => o && wanted.test(o)
                && Gathering.usableTarget(sdk, /^(?:rod )?fishing spot$/i, o, true, spotTool));
            result.shown = shown ?? null;
            if (shown && result.walk === "ok") result.fished = await gatherLoop({ target: "(?:Rod )?Fishing spot", option: shown, npc: true, tool: spotTool, area: { x: spot.x, y: spot.y, z: spotZ }, ms: (step.sessionMinutes ?? 10) * 60000 });
            else result.fished = "no spot offering " + step.option + " in view";
        }
        if (spot) places = Places.note(places, spotKey(spot), Boolean(result.shown) && sdk.getInventory().filter(item => /^raw /i.test(item.name)).length > rawBefore, now);
        result.catch = sdk.getInventory().filter(item => /^raw /i.test(item.name)).map(item => item.name + " x" + (item.amount ?? item.count ?? 1));
    }
    if (diaryTask) { await sdk.waitForTicks(2); const after = diaryNow(); result.diary = { before: diaryBefore, after, counted: diaryBefore != null && after != null && after > diaryBefore }; }
    if (shared.length) Object.defineProperty(result, "sharedSnapshot", { value: rememberShared(poss, sdk.worldCycle?.()), enumerable: false });
    stepDone = true;
    // Its protection prayer goes off with the fight; one still on goes to the next step with it.
    if (praying.prayer) { try { await Questing.prayThrough({ sdk, actions: ctx.actions, step, attacker: Danger.threats({ npcs: sdk.getNearbyNpcs?.({ radius: 10 }) ?? [], me: sdk.getPlayer?.() ?? {} })[0] ?? null, state: praying }); } catch { } }
    // It left because something attacked it: walk away (a bank near, else away from the attacker) with the plain SDK walk, and remember
    // the place, so the next step works somewhere else (Places.avoid; a streak keeps it away longer).
    if (danger.flee && !Danger.died(World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > stepSince))) {
        let at = here; try { const l = sdk.location(sdk.self()); at = { x: l.x, y: l.y, z: l.z ?? 0 }; } catch {}
        const seen = sdk.getNearbyNpc?.(danger.flee.index) ?? danger.flee;
        const bank = await nearestBank(world, plan, at, { places, now, radius: 40, coins: poss.coins.carried });
        const tile = bank ?? Danger.awayFrom(at, seen);
        const w = await ctx.actions.walkTo(tile.x, tile.y, 3, { z: tile.z ?? at.z ?? 0, run: true });
        const met = danger.fleeAt ?? at;
        result.fled = { name: seen?.name ?? danger.flee.name ?? null, level: seen?.combatLevel ?? danger.flee.combatLevel ?? null, at: met };
        places = Places.note(places, Danger.areaKey(met, Places), false, now);
        if (step.k) places = Places.note(places, step.k, false, now);
        result.threat = Danger.describe(danger.flee, at, "left for " + (bank ? bank.name ?? "a bank" : tile.x + "," + tile.y) + (w?.success === false ? " (" + String(w.message ?? "").slice(0, 40) + ")" : ""));
    } else if (danger.fought.length) result.threat = "fought back " + danger.fought.length + " attacker(s)";
    // Only now: it may be killed as it runs (Elvarg's lair, seen live).
    settled = true;
    // It died during the step: where it last stood is where the gravestone lies (the recover step goes back within its 15 minutes).
    // The gravestone's line comes some ticks after the death's: waited for, or its things are thought gone.
    await Danger.graveSaid(sdk, () => World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > stepSince));
    const death = Danger.died(World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > stepSince));
    if (death) { result.diedOn = fellOn ?? undefined; result.died = fell ? { ...fell } : beforeJump ? { ...beforeJump } : lastAlive ? { ...lastAlive } : null; result.graveKept = death.kept; if (death.merged) result.graveMerged = true; result.killer = Danger.killerOf(danger.lastAttacker, result.died, { hunted: world.hunted, level: Fighting.combatLevel(lvAll) }); if (Danger.diedOfThirst(World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > stepSince), result.killer)) result.thirst = true; }
    // Where it died is remembered as a dangerous area, as where it was driven off is (seen live: a bot died cutting trees in
    // Lumbridge and its note kept no trace of it: no death counted, no place marked).
    if (death && result.died && !result.thirst) places = Places.note(places, Danger.areaKey(result.died, Places), false, now);
    // A gear step that did not work (would not wear, not in the bank, not bought) is left for a while (Places), not tried every step.
    if (step.gear && step.do !== "fight" && (!result.supplierDenied || result.bought)) {
        const worked = step.do === "equip" ? result.equipped === true : step.do === "withdraw" ? (result.withdraw ?? []).some(w => /: ok$/.test(w)) : step.do === "buy" ? result.bought === true || result.got === true : true;
        places = Places.note(places, Places.key("gear", 0, 0, step.gear.to + (step.do === "buy" ? " " + (step.via === "ge" ? "ge" : "shop") : "")), worked, now);
        if (step.do === "buy") places = Places.note(places, GEAR_SHOPPING[step.via === "ge" ? "ge" : "shop"], worked, now);
    }
    result.ms = { ...result.ms, act: Date.now() - decided };
    // The game's own reasons for a refusal this step (a quest still to do, a level, membership): classified and kept for the note.
    const said = World.gameSays(sdk, 20).filter(m => (m.serial ?? 0) > chatFrom).map(m => m.text);
    const refusal = Refusal.firstRefusal(said);
    if (refusal) result.refusal = refusal;
    // Saved in the note, kept out of the log line: after the flee and the death above, whose notes were lost when this was set before them.
    Object.defineProperty(result, "places", { value: places, enumerable: false });
    result.acted = true;
    return result;
}

// The note after one acted step: what it learned (places, bank, group storage), what it did and how that went (per-activity statistics).
// A quest errand that got it killed (the Cauldron of Thunder's skeletons): the quest now needs the killer's combat level, as a player
// learns "come back stronger" (seen live: a bot, combat 13, died there twice, with food the second time). The planner then
// trains combat first (Progression: requires.combat), and the quest waits (Questing.next skip).
function questCombatAfter(saved, step) {
    // Its own walkthrough's quest, else the catalogue entry a Quest Helper step plays (step.entry).
    const key = Questing.QUESTS[step?.step?.quest]?.key ?? step?.step?.entry ?? null, level = step?.killer?.level;
    if (!step?.died || !key || !(level > 0)) return saved ?? {};
    return { ...(saved ?? {}), [key]: Math.max(saved?.[key] ?? 0, level) };
}
const withQuestCombat = (entry, questCombat = {}) => entry && questCombat[entry.key] > (entry.requires?.combat ?? 0) ? { ...entry, requires: { ...(entry.requires ?? {}), combat: questCombat[entry.key] } } : entry;
function afterStep(sdk, life, step, v, account, persona, params, ms, seen = {}) {
    const fresh = observe(sdk), poss = possessions({ ...fresh, lastBank: life?.bank ?? null });
    // The quest tab as the client shows it: finished quests and quest points, kept in the note so the saves carry them.
    const questTab = (() => { try { return { done: (sdk.questStates?.({ state: "complete" }) ?? []).map(q => q.name).filter(Boolean), qp: sdk.questPoints?.() ?? null }; } catch { return null; } })();
    const { journal, prices } = Journal.record(life ?? {}, { step: step.step, result: step, verdict: v, levels: seen.levels, snaps: seen.snaps, stop: seen.stop, now: Date.now() });
    const wornNow = (sdk.getEquipment?.() ?? []).map(i => i?.name).filter(Boolean);
    // The old note goes under what this step learned: the journal and prices must not be put back to their old values.
    return mergeLife(life, {
        journal, prices,
        ambition: persona.aspiration, build: params.build && params.build !== "auto" ? params.build : life?.build ?? null,
        shared: step.sharedSnapshot ?? life?.shared ?? null, bank: step.bankSnapshot ?? remember(poss, sdk.worldCycle?.()) ?? life?.bank ?? null,
        progress: step.progress ?? life?.progress ?? null,
        // What the game has refused it and what that needs: kept, so the planner works the need out (quest first, level, membership).
        learned: step.refusal && v?.status !== "SUCCESS" ? Refusal.remember(life?.learned, Refusal.learn(step.refusal, { step: step.step, catalogue: need("knowledge")?.catalogue?.() ?? [], now: Date.now() })) : life?.learned ?? {},
        coinsSeen: fresh.coins, mode: account.modeConfirmed === false ? life?.mode ?? null : account.mode,
        history: account.change ? [...(life?.history ?? []), { ...account.change, at: Date.now() }].slice(-10) : life?.history ?? [],
        last: step.step?.do ?? null, places: step.places ?? life?.places ?? {}, noSpawn: undefined,
        lastAt: seen.at ?? life?.lastAt ?? null,
        questCombat: questCombatAfter(life?.questCombat, step),
        grave: Danger.graveAfter(life, step, Date.now()), door: Danger.doorAfter(life, step),
        wear: Danger.wearAfter(life, step, wornNow, Date.now()), wornLast: step.died || life?.wear ? life?.wornLast ?? null : wornNow, owed: Questing.owedAfter(step, v),
        // The offers it has out on the Exchange and since when (Exchange.rememberOffers): only an offer known to be old is ever taken down.
        offers: (() => { try { return Exchange.rememberOffers(life?.offers, sdk.getGEState?.(), Date.now()); } catch { return life?.offers ?? null; } })(),
        goal: step.goal ? { milestone: step.goal.milestone, session: step.goal.session, at: Date.now() } : life?.goal ?? null,
        // A batch cook's phase: fishing (banking raw loads) or cooking (taking them out a bag at a time).
        batch: step.step?.batch ?? life?.batch ?? null,
        // A gatherer's haul (Gathering.haulAfter): its target, then the batch kept, stored or sold on the Exchange.
        haul: Gathering.haulAfter(life?.haul ?? null, step.step, step, { persona, rules: account?.policy ?? null, now: Date.now(), poss }),
        // What it chose to do and when: kept for its session (see `kept` in live).
        chosen: step.chosen ?? life?.chosen ?? null,
        // What Quest Helper said its quests need (Questing.helperEntry), by quest key.
        questHelper: step.questHelper ?? life?.questHelper ?? {},
        // Where it last saw the NPC each Quest Helper follow step names, so after a logout it goes back there first (a player remembers).
        followSeen: Helper.followSeenAfter(life?.followSeen, step, Date.now()),
        // The Slayer masters it has asked: the levels a refusal named, who gave a task, who replaced another's (Slayer.mastersAfter).
        slayerMasters: Slayer.mastersAfter(life?.slayerMasters ?? {}, step.step, step),
        // Where each quest's last Quest Helper step was (Helper.helperAtAfter): a follow step looks there for its NPC.
        helperAt: Helper.helperAtAfter(life?.helperAt, step.step),
        // Each quest's outcomes and holds (Questing.questLogAfter): read after a fleet stops by scripts/living-quests.cjs.
        questLog: Questing.questLogAfter(life?.questLog ?? {}, step, v, Date.now(), Helper.PLAYS, questTab?.done ?? [], sdk.location(sdk.self())),
        questsDone: questTab?.done ?? life?.questsDone ?? [],
        // NPCs it learned never to shear (the Sheep Shearer Thing), by id: what it saw happen, kept.
        shunNpcs: step.shunNpcs ?? life?.shunNpcs ?? [],
        questPoints: questTab?.qp ?? life?.questPoints ?? null,
        bankLookAt: step.step?.look && !step.bankSnapshot ? Date.now() : life?.bankLookAt ?? null,
        // Quests it has begun, by catalogue key: an interrupted quest is resumed (Choices: "already started it") after a restart.
        questsStarted: step.step?.quest && Questing.QUESTS[step.step.quest]?.key ? { ...(life?.questsStarted ?? {}), [Questing.QUESTS[step.step.quest].key]: life?.questsStarted?.[Questing.QUESTS[step.step.quest].key] ?? Date.now() } : life?.questsStarted ?? {},
        // Shop prices it could not pay, by item (the price the open shop showed): forgotten once it buys the item.
        asks: Exchange.asksAfter(life?.asks, step.step, step.ge, Date.now()),
        unaffordable: { ...Life.unaffordableAfter(life?.unaffordable, step.step, step, Date.now(), v), ...Object.fromEntries((Array.isArray(step.unreachableItems) ? step.unreachableItems : []).map(n => [String(n).toLowerCase(), { price: null, unreachable: true, at: Date.now() }])) },
        // The monsters that attacked or killed it, where and how strong (Danger.remember): walks go around them (walkTile).
        dangers: Danger.beaten(Danger.rememberAfter(life?.dangers, step, Date.now()), step.step, step),
        // The patches it planted (Farming): looked after on later steps.
        farm: step.farm ?? Farming.pruned(life?.farm ?? {}, Date.now()),
        // Its house (Construction.heard): bought or not and in which town, from what the game said this step.
        house: Construction.houseAfter(life?.house ?? {}, step, World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > (step.chatFrom ?? Infinity)).map(m => m.text), seen.levels?.after?.construction ?? null),
        // Items its trips need (a Shantay pass on the way; waterskins the desert's warnings ask for): bought before it goes back.
        fares: Life.faresAfter(life?.fares, step.fareAsked, Date.now()),
        travelItems: Life.travelItemsAfter(life?.travelItems, { travelItems: [...(step.travelItems ?? []), ...Places.tripNeeds(World.gameSays(sdk, 30).filter(m => (m.serial ?? 0) > (step.chatFrom ?? Infinity)))] }, Date.now(),
            n => (fresh?.inventory ?? []).filter(i => String(i.name).toLowerCase() === String(n).toLowerCase()).reduce((t, i) => t + (i.amount ?? 1), 0)),
        wayKept: Life.wayKeptAfter(life?.wayKept, step, Date.now()),
        // Food a quest's fight sent it to the bank for, until it is taken out (Fighting.provision).
        foodOwed: Fighting.foodOwedAfter(life?.foodOwed, step.step, Date.now()),
        // Items it took out to sell for coins, until a sell step (or 20 minutes): Life.sellingNow.
        selling: Life.sellingAfter(life?.selling, step.step, Date.now()),
        // When it last found no shop or bank it could reach (a Home Teleport next); cleared once it teleports.
        // When Home Teleport can be cast again, after the game refused it for its cooldown (Life.homeCooldownAfter).
        homeCooldown: Life.homeCooldownAfter(life?.homeCooldown, step.step, step, Date.now()),
        stranded: Life.strandedAfter(life?.stranded, step, Date.now()),
        penned: Life.pennedAfter(life?.penned, step, (() => { try { return sdk.location(sdk.self()) ?? null; } catch { return null; } })(), Date.now()),
        strandedFrom: Life.strandedFromAfter(life?.strandedFrom, step, (() => { try { return sdk.location(sdk.self()) ?? null; } catch { return null; } })()),
        bankMiss: Life.bankMissAfter(life?.bankMiss, step),
        hemmed: Life.hemmedAfter(life?.hemmed, step, (() => { try { return sdk.location(sdk.self()) ?? null; } catch { return null; } })(), Date.now()),
        // Watches of a scene that said nothing, in a row (Questing.inInstance leaves after two).
        sceneQuiet: Questing.sceneQuietAfter(life?.sceneQuiet, step.step, step, Date.now()),
        // Quest items it has carried (Rune Mysteries' talisman and package): where it is when it holds none of them now.
        questMarks: step.step?.quest && Questing.QUESTS[step.step.quest]?.marks ? [...new Set([...(life?.questMarks ?? []), ...Questing.QUESTS[step.step.quest].marks.filter(n => fresh.inventory?.some?.(i => i.name === n) ?? sdk.getInventory().some(i => i.name === n))])] : life?.questMarks ?? [],
        // Diary tasks whose first half it did in the place (oak logs cut in Lumbridge): the burn there counts next.
        diaryChopped: step.step?.diary ? { ...(life?.diaryChopped ?? {}), [step.step.diary]: step.step.do === "gather" ? (fresh.inventory ?? sdk.getInventory()).some(i => (step.step.products ?? []).includes(i.name)) || Boolean(life?.diaryChopped?.[step.step.diary])
            : step.step.do === "burn" ? false : Boolean(life?.diaryChopped?.[step.step.diary]) } : life?.diaryChopped ?? {},
        // A diary task's phase: a phase that must carry its product (oak logs cut in the place) moves on once it holds them; a counted
        // task starts over (and is done).
        diaryPhase: step.step?.diary ? (({ [step.step.diary]: _, ...rest }) => step.diary?.counted ? rest : { ...rest, [step.step.diary]: (() => {
            const row = Objectives.DIARY_TASKS.find(r => r.key === step.step.diary), at = step.step.phase ?? 0, carry = row?.steps?.[at]?.carry;
            return carry && (fresh.inventory ?? sdk.getInventory()).some(i => i.name === carry) ? at + 1 : at; })() })(life?.diaryPhase ?? {}) : life?.diaryPhase ?? {},
        // A diary task the tab counted (its done count rose): not played again.
        // A diary task that keeps failing (three cycles) is set aside for a while; a settled cycle (a phase that worked) clears it.
        diaryStuck: step.step?.diary ? Objectives.diaryStuckAfter(life?.diaryStuck ?? {}, step.step.diary, { counted: Boolean(step.diary?.counted), settled: v?.status === "SUCCESS" || v?.status === "IN_PROGRESS" }, Date.now()) : life?.diaryStuck ?? {},
        diaryDone: step.diary?.counted && step.step?.diary ? { ...(life?.diaryDone ?? {}), [step.step.diary]: Date.now() } : life?.diaryDone ?? {},
        stats: Activity.tally(life?.stats ?? {}, step.step, v, ms, Date.now()),
        // Its account history for a population comparison (start and end level and wealth, choices, changes, time stuck, quests, gear).
        census: Census.update(life?.census, { now: Date.now(), skills: fresh.skills, wealth: (poss.coins.carried ?? 0) + (poss.coins.banked ?? 0), step: step.step ?? {}, v,
            chose: step.chose, encounter: step.encounter, died: Boolean(step.died), worn: (sdk.getEquipment?.() ?? []).map(i => i.name), ms }),
        // What each monster cost it (kills seen, food, retreats, deaths), at the combat level it had then.
        monsters: step.encounter ? Fighting.learn(life?.monsters ?? {}, { ...step.encounter, power: Fighting.power({ levels: Object.fromEntries(fresh.skills.map(s => [String(s.name).toLowerCase(), s.baseLevel])),
            wielded: sdk.getEquipmentItem?.(3)?.name ?? null, worn: (sdk.getEquipment?.() ?? []).map(i => i.name), carried: sdk.getInventory().map(i => i.name) }) }, Date.now()) : life?.monsters ?? {},
    });
}

// Spread heavy step decisions across game ticks so a large fleet (50-100+ bots) does not pile dozens of synchronous
// `live()` decisions onto the same event-loop turn. Immediate reactions (under attack) bypass the gate.
const DECIDES_PER_TICK = 2, DECIDE_MAX_WAIT_TICKS = 25;
const decideGate = { slot: -1, used: 0 };
async function waitForDecideSlot(sdk, urgent) {
    if (typeof sdk?.waitForTicks !== "function") return;
    for (let waited = 0; waited < DECIDE_MAX_WAIT_TICKS; waited++) {
        if (urgent?.()) return;
        const slot = (() => { try { const t = sdk.tick?.(); return Number.isFinite(t) ? t : Math.floor(Date.now() / 600); } catch { return Math.floor(Date.now() / 600); } })();
        if (decideGate.slot !== slot) { decideGate.slot = slot; decideGate.used = 0; }
        if (decideGate.used < DECIDES_PER_TICK) { decideGate.used += 1; return; }
        await sdk.waitForTicks(1);
    }
}

// No more play at once than the owner allows (Settings): the others stand by and look again in a minute.
async function run(context) {
    if (!context.params?.act) return play(context);
    const name = observe(adapt(context).sdk).name;
    if (!Settings.enter(name)) { await adapt(context).sdk.waitForTicks(100); return { mode: "full", most: Settings.get("maxCharacters") }; }
    try { return await play(context, () => Settings.enter(name), now => Settings.tell(name, now)); } finally { Settings.leave(name); }
}

async function play(context, heard = () => {}, tell = () => {}) {
    // The SDK may be flat or grouped (read/queries/actions); every call below goes through one adapter.
    const ctx = adapt(context);
    const { sdk, state, log } = ctx, params = Settings.params(ctx.params);
    const observation = observe(sdk);
    const { persona, status, life: saved } = notebook(sdk, observation.name, params.remember, params.reroll);
    const account = accountOf(sdk, persona, params, saved);
    // A new character (a plan row with `setup: { onboarded: false }`): its first-login screens first, answered as a player answers them, and the
    // starter kit from Tutorial Island's own exit (Onboarding). Not through them yet: it says why and this run ends; the next one tries again.
    if (params.act && Onboarding.pending(sdk)) {
        const first = await Onboarding.firstLogin(sdk, ctx.actions, { seed: persona.seed ?? Persona.seedFor(observation.name) });
        log(JSON.stringify({ onboarding: first }));
        if (!first?.done) {
            // Not through: a give-up in the journal (the panel's troubleshooting), and a wait that grows each time before the next run tries.
            const retry = Onboarding.afterFailure(saved ?? {}, first, { at: sdk.location?.(sdk.self()) ?? null });
            if (params.remember) store(sdk, mergeLife(saved, { journal: retry.journal }));
            await sdk.waitForTicks(retry.waitTicks);
            return { mode: "onboarding", persona, status, onboarding: first, waitTicks: retry.waitTicks };
        }
    }
    const choice = propose(observation, persona, params.minutes);
    // The bot host may start another run on completion. Avoid repeated identical logs.
    const preview = { mode: "preview", persona, status, choice };
    if (params.wish) {
        // Read only the quests in the wish's chain, as the quest tab shows them, and base levels already observed.
        const world = need("knowledge");
        if (!world) preview.wish = unavailable("knowledge");
        else {
            const done = key => sdk.questComplete(sdk.self(), world.lookup(key).name);
            const levels = new Map(observation.skills.map(skill => [skill.name, skill.baseLevel]));
            preview.wish = world.aspire(params.wish, done, skill => levels.get(skill) ?? null);
        }
    }
    if (params.fight) {
        // Combat advice for one monster at the levels observed: styles by weakness, protection, eligibility, and the gear the levels allow.
        const combat = need("combat"), world = need("knowledge");
        if (!account.policy.combat) preview.fight = { refused: "a " + account.build + " build does not fight", account: account.mode + "/" + account.build };
        else if (!combat) preview.fight = unavailable("combat");
        else {
            // A build's caps count as its levels: a pure never wears Defence gear, whatever its real Defence is.
            const levels = Account.capLevels(Object.fromEntries(observation.skills.map(skill => [String(skill.name).toLowerCase(), skill.baseLevel])), account.policy.caps);
            const plan = combat.fight.plan(params.fight, levels, true);
            // Quests and skills the Wiki lists for the boss itself, when the monster is also a world boss entry (needs the knowledge package).
            const bossKey = "bosses/" + String(params.fight).replace(/^monsters\//, "");
            const required = world?.lookup(bossKey) ? world.aspire(bossKey, key => sdk.questComplete(sdk.self(), world.lookup(key).name), skill => levels[skill] ?? null) : null;
            const style = plan.bestStyle ?? "melee";
            preview.fight = plan.known ? { ...plan, eligible: plan.eligible && required?.eligible !== "no", world: required ? { eligible: required.eligible, firstStep: required.firstStep, missingQuests: required.missing?.length, skillGaps: required.skillGaps } : world ? null : unavailable("knowledge"), order: plan.order.slice(0, 3), ...shop(levels, style, observation, persona), upgrades: combat.equip.upgrades(levels, style).slice(0, 3).map(u => u.slot + ": " + u.item.name) } : plan;
        }
    }
    if (params.train) {
        // How to train one skill at its observed level, from the Wiki guides: the methods that fit now and the next ones that open. A guide
        // names quests and gear without saying which are needed, so they are listed as named, and `note` says what was not checked.
        const skilling = need("skilling");
        if (!account.policy.trains(String(params.train).toLowerCase(), observation.skills.find(s => s.name === String(params.train).toLowerCase())?.baseLevel ?? 1)) preview.train = { refused: "a " + account.build + " build keeps " + String(params.train).toLowerCase() + " at " + account.policy.caps[String(params.train).toLowerCase()] };
        else if (!skilling) preview.train = unavailable("skilling");
        else {
            const skill = String(params.train).toLowerCase();
            const row = observation.skills.find(x => String(x.name).toLowerCase() === skill);
            const level = row?.baseLevel ?? 1;
            const members = playsMembers(sdk, params), world = need("knowledge");
            const finished = key => { const name = world?.lookup(key)?.name; return Boolean(name && sdk.questComplete?.(sdk.self(), name)); };
            const brief = m => ({ name: m.n, min: m.min, max: m.max, xph: m.xph?.[1], unfinishedQuests: (m.q ?? []).filter(q => !finished(q)), gear: (m.g ?? []).slice(0, 5) });
            preview.train = { skill, level, members, note: "Matched by level and membership only. The unfinished quests and the gear are the ones the guide names; whether a method needs them was not checked.",
                now: skilling.train.methodsFor(skill, level, { members }).slice(0, 3).map(brief), next: skilling.train.ahead(skill, level, { members }).slice(0, 2).map(brief) };
        }
    }
    if (params.act || params.life) {
        // The character's own life. Preview (life without act) shows the next step only. Acting runs up to `cycles` steps, each judged by
        // what actually changed (Activity.verdict), and stops early when it is not getting anywhere (Activity.shouldStop).
        let { life } = notebook(sdk, observation.name, false);
        // What it finished before it kept notes, or without noticing: the diary journal shows each done task struck through. Read once
        // a run, before choosing, so a done task is not chosen again.
        if (params.act) {
            const delay = openingDelay(observation.name);
            for (let n = 0; n < delay; n++) {
                const p = sdk.getPlayer?.();
                if (!p || p.inCombat || p.hitpoints < p.maxHitpoints || !sdk.waitForTicks) break;
                await sdk.waitForTicks(1);
            }
            const seenDone = await readJournals(sdk).catch(() => []);
            const newly = seenDone.filter(k => !life?.diaryDone?.[k]);
            if (newly.length) {
                life = { ...(life ?? {}), diaryDone: { ...(life?.diaryDone ?? {}), ...Object.fromEntries(newly.map(k => [k, Date.now()])) } };
                if (params.remember) store(sdk, life);
                log(JSON.stringify({ journal: { done: newly } }));
            }
        }
        const cycles = params.act ? Math.max(1, Math.min(200, Number(params.cycles) || 1)) : 1;
        const until = Date.now() + Math.max(1, Number(params.minutes) || 30) * 60000;
        const history = [];
        // Its own agenda inside the plan's time: what kind of session, when it gets bored of one activity (Agenda).
        const agenda = Agenda.session({ persona, policy: account.policy, coins: observation.coins });
        const onActivity = {};
        const boredOf = new Set();
        let givenUp = 0;
        preview.agenda = agenda;
        const guided = {}; // each quest's step the guide showed last (Helper.toldOn)
        const synced = {}; // when it last opened each quest's journal for the guide (Questing.resync)
        const transfers = [];
        let gap = 0, lastEnd = Date.now();
        for (let i = 0; i < cycles && Date.now() < until; i++) {
            heard();
            const seen = i === 0 && !params.act ? observation : observe(sdk);
            // Attacked, for the verdict: a monster (an NPC with Attack) facing it, as the watchdog reads it (Danger.threats). getPlayer().inCombat
            // is also true when it faces a shopkeeper or a banker, or they face it: every trade read as an attack (seen live: a bot
            // and 1025 "attacked during sell" at the general stores, then withdrew and tried again, over and over).
            const underAttack = () => { try { return Danger.threats({ npcs: sdk.getNearbyNpcs?.({ radius: 10 }) ?? [], me: sdk.getPlayer?.() ?? {} }).length > 0; } catch { return false; } };
            if (params.act) await waitForDecideSlot(sdk, underAttack);
            const before = Activity.snapshot({ inventory: sdk.getInventory(), skills: sdk.getSkills(), at: sdk.location(sdk.self()), inCombat: underAttack() });
            const started = Date.now();
            const left = (until - Date.now()) / 60000;
            const over = { done: false };
            // This cycle's own reading, for the step and for the note: a Hardcore that fell on an earlier step is an Ironman from here on.
            const current = accountOf(sdk, persona, params, life);
            const acting = {}; // what it set out to do, for a step that throws: its quest counts that failure too
            try { preview.life = await live(ctx, seen, persona, life, current, { acting, bored: boredOf, left, over, transfers, agenda, onActivity, synced, guided, tell }); }
            catch (error) { preview.life = { step: acting.step, error: String(error?.message ?? error).slice(0, 200) }; }
            finally { over.done = true; }
            if (preview.life?.goal?.session !== "questing") ctx.closeGuide();
            lastEnd = Date.now();
            if (!params.act) break;
            const after = Activity.snapshot({ inventory: sdk.getInventory(), skills: sdk.getSkills(), at: sdk.location(sdk.self()), inCombat: underAttack() });
            const v = preview.life.error ? { status: Activity.STATUS.FAILED, why: preview.life.error, gained: { coins: 0, xp: {} } } : Activity.verdict(preview.life.step, before, after, preview.life);
            preview.life.verdict = v;
            const acted = preview.life.step;
            if (["bank", "withdraw"].includes(acted?.do)) {
                transfers.push({ do: acted.do, notes: acted.notes, amounts: acted.amounts, before: before.items, after: after.items });
                if (transfers.length > 2) transfers.shift();
            } else transfers.length = 0;
            history.push(Activity.record(preview.life.step, v));
            const doing = preview.life.goal?.session;
            if (doing) {
                onActivity[doing] = (onActivity[doing] ?? 0) + (Date.now() - started) / 60000;
                if (!params.activity || params.activity === "auto") {
                    if (Agenda.bored(agenda, onActivity[doing]) && !boredOf.has(doing)) { boredOf.add(doing); preview.life.bored = doing; }
                }
            }
            // Acting changes the world between runs, so every acting step logs, even when the preview signature repeats.
            // The time between the previous step's end and this one's start (judging, saving, the pause), logged with this step.
            if (preview.life?.ms) preview.life.ms.before = gap;
            log(JSON.stringify({ cycle: i + 1, life: preview.life }));
            // A persistent character tries the same failing thing longer before it gives up on it (2 to 4 times).
            const stop = Activity.shouldStop(history, 2 + Math.round((persona.persistence ?? 50) / 50));
            const levelsOf = list => Object.fromEntries(list.map(x => [String(x.name).toLowerCase(), x.baseLevel]));
            const at = (() => { try { const l = sdk.location(sdk.self()); return inDeathsOffice(sdk) || l.x > 6400 ? null : { x: l.x, y: l.y, z: l.z ?? 0 }; } catch { return null; } })();
            life = afterStep(sdk, life, preview.life, v, current, persona, params, Date.now() - started, { at: preview.life.step?.do === "recover" ? null : at ?? null, snaps: { before, after }, levels: { before: levelsOf(seen.skills), after: levelsOf(observe(sdk).skills) }, stop });
            if (params.remember) store(sdk, life);
            tell({ went: v.status, at, combat: sdk.getPlayer?.()?.combatLevel ?? null, total: observe(sdk).skills.reduce((sum, s) => sum + (s.baseLevel ?? 0), 0), quests: life?.questsDone?.length ?? null, journal: life?.journal ?? [] });
            if ((i + 1) % 10 === 0) log(JSON.stringify({ cycle: i + 1, census: Census.summary(life.census, life) }));
            // Choosing for itself (auto), a give-up is not the end of its day: it notes it (the journal, and bored of it this session)
            // and reconsiders; three give-ups in a row end the run. An activity the plan asked for stops, questing apart (Activity.afterGiveUp).
            if (stop) {
                preview.stopped = stop;
                const then = Activity.afterGiveUp({ activity: params.activity, givenUp: givenUp + 1, doing });
                if (then === "end") break;
                history.length = 0;
                givenUp += 1;
                if (then === "again") { await sdk.waitForTicks(10); continue; }
                // Cornered while fleeing: the activity is not to blame, so it is neither held nor dropped for the session (Journal.record).
                if (preview.life.step?.do !== "flee") {
                    if (!Activity.toolStop(stop)) boredOf.add(doing);
                    // Remembered with a retry time that grows each time it fails again, so a restart does not start the same loop over.
                    const hold = Activity.nextHold(life.holds?.[doing], stop, Date.now());
                    life = { ...life, holds: { ...(life.holds ?? {}), [doing]: hold } };
                    if (params.remember) store(sdk, life);
                }
            } else if (v.status === Activity.STATUS.SUCCESS) { givenUp = 0; if (doing && life.holds?.[doing] && Object.keys(v.gained?.xp ?? {}).length) { const { [doing]: _gone, ...rest } = life.holds; life = { ...life, holds: rest }; } }
            // One tick to the next step, as a player clicks again a tick or so after the last thing ended (RSProx recording 371: next
            // attack 1 to 3 ticks after the chicken died). Only the first step waits a few ticks more, differing by character, so a crowd
            // started together does not act in step.
            await sdk.waitForTicks(i === 0 ? 1 + ((persona.attention ?? 0) % 5) : stepGap(persona));
            gap = Date.now() - lastEnd;
        }
        if (params.act) preview.cycles = history;
    }
    if (params.probeChild) preview.child = await probeChild(ctx);
    const signature = JSON.stringify(preview);
    if (state.living?.signature !== signature) log(signature);
    state.living = { signature };
    await sdk.waitForTicks(20);
    return preview;
}

const ACTIVITIES = ["auto", "fishing", "woodcutting", "mining", "firemaking", "fletching", "smithing", "agility", "combat", "questing"];
// Read by the packager as it is written here: literal values only.
const CONFIG = {
    "LivingPlayer:maxCharacters": { type: "number", default: 100, min: 1, max: 1200, integer: true, label: "Most characters at once", help: "Living Players that play at the same time. Others stand by until one leaves. More characters cost server time and memory." },
    "LivingPlayer:startWithServer": { type: "boolean", default: false, label: "Start with the server", help: "The characters made with ::living add log in when the server starts. Off: they wait for ::living start." },
    "LivingPlayer:starterSet": { type: "enum", default: "basic", values: [{ value: "basic", label: "Coins, basic gear and tools" }, { value: "coins", label: "Coins only" }, { value: "none", label: "Nothing" }], label: "Starter set", help: "What a new character finds in its bank, once. Characters already made keep what they have." },
    "LivingPlayer:starterCoins": { type: "number", default: 5000, min: 0, max: 100000000, integer: true, label: "Starter coins", help: "The coins in the starter set." },
    "LivingPlayer:namePrefix": { type: "string", default: "Living", label: "Name prefix", help: "What the names of new characters start with, up to 8 letters." },
    "LivingPlayer:xpRate": { type: "number", default: 1, min: 0.1, max: 1000, label: "Experience rate", help: "Living Players' experience is multiplied by this, on top of the world's own rate. Other players are not affected." },
    "LivingPlayer:members": { type: "boolean", default: true, label: "Members content", help: "Living Players use members content on a members world. Off: free-to-play content only." },
    "LivingPlayer:quests": { type: "boolean", default: true, label: "Quests", help: "Living Players do quests. This needs the Quest Helper bridge." },
    "LivingPlayer:combat": { type: "boolean", default: true, label: "Combat", help: "Living Players fight monsters. Off: they run from whatever attacks them." },
    "LivingPlayer:grandExchange": { type: "boolean", default: true, label: "Grand Exchange", help: "Living Players may buy and sell on the Grand Exchange." },
    "LivingPlayer:unfinishedQuests": { type: "boolean", default: false, label: "Try unfinished quests", help: "Living Players also try the quests they cannot yet finish. They may get stuck in one for hours." },
    "LivingPlayer:wilderness": { type: "boolean", default: true, label: "Wilderness", help: "Living Players may train, shop and fight in the Wilderness. Off: only a quest leads them there." },
    "LivingPlayer:trainFishing": { type: "boolean", default: true, label: "Fishing", help: "Living Players train Fishing." },
    "LivingPlayer:trainCooking": { type: "boolean", default: true, label: "Cooking", help: "Living Players train Cooking." },
    "LivingPlayer:trainWoodcutting": { type: "boolean", default: true, label: "Woodcutting", help: "Living Players train Woodcutting." },
    "LivingPlayer:trainFiremaking": { type: "boolean", default: true, label: "Firemaking", help: "Living Players train Firemaking." },
    "LivingPlayer:trainMining": { type: "boolean", default: true, label: "Mining", help: "Living Players train Mining." },
    "LivingPlayer:trainSmithing": { type: "boolean", default: true, label: "Smithing", help: "Living Players train Smithing." },
    "LivingPlayer:trainCrafting": { type: "boolean", default: true, label: "Crafting", help: "Living Players train Crafting." },
    "LivingPlayer:trainFletching": { type: "boolean", default: true, label: "Fletching", help: "Living Players train Fletching." },
    "LivingPlayer:trainRunecrafting": { type: "boolean", default: true, label: "Runecrafting", help: "Living Players train Runecrafting." },
    "LivingPlayer:trainHerblore": { type: "boolean", default: true, label: "Herblore", help: "Living Players train Herblore." },
    "LivingPlayer:trainFarming": { type: "boolean", default: true, label: "Farming", help: "Living Players train Farming." },
    "LivingPlayer:trainAgility": { type: "boolean", default: true, label: "Agility", help: "Living Players train Agility." },
    "LivingPlayer:trainThieving": { type: "boolean", default: true, label: "Thieving", help: "Living Players train Thieving." },
    "LivingPlayer:trainHunter": { type: "boolean", default: true, label: "Hunter", help: "Living Players train Hunter." },
    "LivingPlayer:trainSlayer": { type: "boolean", default: true, label: "Slayer", help: "Living Players take Slayer tasks. This needs Combat too." },
    "LivingPlayer:trainConstruction": { type: "boolean", default: true, label: "Construction", help: "Living Players train Construction." },
    "LivingPlayer:trainPrayer": { type: "boolean", default: true, label: "Prayer", help: "Living Players bury bones for Prayer." },
    "LivingPlayer:trainMagic": { type: "boolean", default: true, label: "Magic", help: "Living Players use spells, to train and to fight." },
};

const script = {
    id: "living_player",
    name: "Living Player",
    description: "Characters that play the game for themselves: skills, quests, fights, shops and the Grand Exchange, each with its own goals and memory.",
    params: {
        // A run started on an existing player through the agent MCP is stopped by the host after 10 minutes (Runner DEFAULT_TIMEOUT_MS):
        // give 9 there. A bot the plan logs in runs without that limit.
        minutes: { type: "number", label: "Minutes a run lasts, before the next begins", min: 1, max: 240, default: 60 },
        remember: { type: "boolean", label: "Keep its persona and memory on this account", default: true },
        reroll: { type: "string", label: "A word: a new persona and an empty memory, once per word (the same word again changes nothing; levels and items stay)", default: "" },
        wish: { type: "string", label: "A distant goal, by world key (skills/herblore, quests/druidic-ritual): the planner works toward it", default: "" },
        fight: { type: "string", label: "A monster to prepare for, by world key (preview only)", default: "" },
        train: { type: "string", label: "A skill to look up training methods for (preview only)", default: "" },
        life: { type: "boolean", label: "Play its own life (off: only its persona and goal)", default: true },
        build: { type: "choice", label: "What the account plays for (auto: from its persona)", choices: ["auto", "main", "wealth", "skiller", "pure", "completionist", "def10", "def20", "void", "zerker", "med", "mauler", "defence-pure", "combat-only", "specialist"], default: "auto" },
        act: { type: "boolean", label: "Play (off: only say what it would do next)", default: true },
        activity: { type: "choice", label: "What to do (auto: what this character likes)", choices: ACTIVITIES, default: "auto" },
        method: { type: "string", label: "An exact method by registry key (skill:kind:name), checked and carried through the whole step", default: "" },
        diary: { type: "string", label: "A diary task to play by its key (Objectives.DIARY_TASKS, e.g. diary:lumbridge:easy:oak)", default: "" },
        priority: { type: "choice", label: "Preferred activity in auto mode, with preparation and alternatives", choices: ACTIVITIES, default: "auto" },
        cycles: { type: "number", label: "Steps in a row (it stops early when stuck)", min: 1, max: 200, default: 200 },
        members: { type: "boolean", label: "A member: plays members content on a members world (off: free-to-play content only)", default: true },
        probeChild: { type: "boolean", label: "Run one bounded child call on the current tile (test)", default: false },
    },
    run,
};

function registerScript(event) {
    event.register(script);
}

module.exports = {
    name: "LivingPlayer",
    description: script.description,
    script,
    config: CONFIG,
    clickJitter, stepGap, openingDelay, reachOrWalk, tryBarrier, throughMaze, behindDoor, overRocks, pastObstacle, clearWay, otherSide, questCombatAfter, withQuestCombat, reachableNear, reachableSpot, shoreBeside, byRoute, unreachableToRemember, nearestKeepers, nearestBank,
    afterStep, saidInStep, sendWalk, fetchSpawn, shelfCheck, playWords, fightCandidates, reachableTarget, reachableFirst, withGates, readJournals, worthTheWalk, furtherKeepers, combatStyle,
    register(api) {
        Settings.load(api, CONFIG);
        link = connect(api, WANTS);
        const town = Town.register(api, { lacks: () => (link.status().problems.some(p => p.kind !== "duplicate") ? ["the Living Data plugin"] : []) });
        Window.register(api, town);
        api.onCustomEvent("plugins:loaded", () => {
            const lacks = link.status().problems.filter(p => p.kind !== "duplicate").map(p => p.name);
            if (lacks.length) console.warn("[LivingPlayer] Install the Living Data plugin too (missing or too old: " + lacks.join(", ") + "). Without it characters know no quests, monsters, gear or prices.");
        });
        api.persistAttribute(NOTE);
        api.onCustomEvent("sdk:collect-scripts", registerScript);
    },
};
