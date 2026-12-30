"use strict";
// What a server owner sets: the plugin's own settings (world.json pluginConfig, the Plugins panel).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { execFileSync } = require("child_process");
const S = require("../../../../living-player/src/Settings.LivingPlayer");
const Choices = require("../../../../living-player/src/Choices.LivingPlayer");
const plugin = require("../../../../living-player/src/LivingPlayer.plugin.js");

const host = (values = {}) => ({ onCustomEvent() {}, emitCustomEvent() {}, persistAttribute() {}, getPluginConfig: (key, other) => values[key] ?? other });

test("every setting is declared with the default it is read with, and the packager can read the declarations from the built file", () => {
    S.load(host());
    for (const [key, o] of Object.entries(plugin.config)) assert.equal(S.get(key.split(":")[1]), o.default, key);
    assert.deepEqual(Object.keys(plugin.config).map(k => k.split(":")[1]).sort(), Object.keys(S.DEFAULTS).sort());
    const repo = path.join(__dirname, "../..");
    const read = JSON.parse(execFileSync(process.execPath, [path.join(repo, "../../../scripts/plugin-config.cjs"), path.join(repo, "../../living-player/src/LivingPlayer.plugin.js")], { encoding: "utf8" }));
    assert.deepEqual(read, plugin.config);
});

test("a quest not yet played to its end is left alone, unless the owner lets them try", () => {
    const catalog = [{ questKey: "monkey_madness_ii", supported: true }, { questKey: "dwarf_cannon", supported: true }];
    S.load(host());
    assert.equal(Choices.helperNext(catalog, { members: true, held: S.questHeld(() => false) }), "dwarf_cannon");
    assert.equal(S.questHeld(k => k === "dwarf_cannon")("dwarf_cannon"), true, "a quest held for its own reason stays held");
    S.load(host({ "LivingPlayer:unfinishedQuests": true }));
    assert.equal(Choices.helperNext(catalog, { members: true, held: S.questHeld(() => false) }), "monkey_madness_ii");
    S.load(host());
});

test("with the Exchange switched off nobody is routed to it", () => {
    const policy = { exchange: true, routes: r => r.via !== "trade" };
    S.load(host({ "LivingPlayer:grandExchange": false }));
    const off = S.policy(policy);
    assert.equal(off.exchange, false);
    assert.equal(off.routes({ via: "ge" }), false);
    assert.equal(off.routes({ via: "shop" }), true);
    assert.equal(off.routes({ via: "trade" }), false);
    S.load(host());
    assert.equal(S.policy(policy), policy);
});

test("no more play at once than the owner allows; one that leaves, or is never heard of again, makes room", () => {
    S.load(host({ "LivingPlayer:maxCharacters": 2 }));
    assert.deepEqual([S.enter("a", 0), S.enter("b", 0), S.enter("c", 0), S.enter("a", 1)], [true, true, false, true]);
    S.leave("b");
    assert.equal(S.enter("c", 2), true);
    assert.equal(S.enter("d", 3), false);
    assert.equal(S.enter("d", 60 * 60000), true);
    for (const n of ["a", "b", "c", "d"]) S.leave(n);
    S.load(host());
});

test("started with nothing chosen, a character plays its own life and keeps its memory", () => {
    const p = plugin.script.params;
    assert.deepEqual([p.act.default, p.life.default, p.remember.default, p.activity.default, p.cycles.default], [true, true, true, "auto", 200]);
});

test("without Living Data the server's owner is told, once, at the start", () => {
    const told = [], was = console.warn; console.warn = m => told.push(m);
    try {
        const start = offers => { const hooks = new Map(), api = { ...host(), onCustomEvent: (n, h) => hooks.set(n, [...(hooks.get(n) ?? []), h]), emitCustomEvent: (n, e) => (hooks.get(n) ?? []).forEach(h => h(e)) };
            if (offers) require("../../../../living-data/src/LivingData.plugin.js").register(api); plugin.register(api); api.emitCustomEvent("plugins:loaded", {}); };
        start(true);
        assert.deepEqual(told, []);
        start(false);
        assert.equal(told.length, 1);
        assert.match(told[0], /Living Data/);
    } finally { console.warn = was; }
});

test("quests, combat and members content can each be switched off for everybody", () => {
    S.load(host({ "LivingPlayer:quests": false, "LivingPlayer:combat": false, "LivingPlayer:members": false }));
    assert.equal(S.questHeld(() => false)("dwarf_cannon"), true);
    const off = S.policy({ exchange: true, combat: true, fleeWhenAttacked: false, routes: () => true });
    assert.deepEqual([off.combat, off.fleeWhenAttacked, off.exchange], [false, true, true]);
    assert.equal(S.params({ members: true, act: true }).members, false);
    S.load(host());
    assert.equal(S.questHeld(() => false)("dwarf_cannon"), false);
    assert.equal(S.policy({ exchange: true, combat: true, routes: () => true }).combat, true);
    assert.equal(S.params({ members: true }).members, true);
    assert.equal(S.params({ members: false }).members, false, "a plan can still hold one character to free play");
});

const Account = require("../../../../living-player/src/Account.LivingPlayer");
const SKILLS = "fishing cooking woodcutting firemaking mining smithing crafting fletching runecrafting herblore farming agility thieving hunter slayer construction prayer magic".split(" ");
const keyOf = skill => "train" + skill[0].toUpperCase() + skill.slice(1);

test("each skill can be switched off by itself: nobody trains it, everything else goes on", () => {
    const rules = Account.policy({ persona: { likes: {} }, build: "main" });
    S.load(host());
    assert.equal(S.policy(rules), rules, "all on: the account's own rules, untouched");
    for (const skill of SKILLS) {
        S.load(host({ ["LivingPlayer:" + keyOf(skill)]: false }));
        const off = S.policy(rules);
        assert.deepEqual(SKILLS.filter(s => !off.trains(s, 5)), [skill]);
        assert.deepEqual([off.combat, off.exchange, off.wilderness, off.trains("attack", 5)], [rules.combat, rules.exchange, rules.wilderness, true], skill);
    }
    S.load(host({ "LivingPlayer:trainRunecrafting": false }));
    assert.equal(S.policy(rules).trains("Runecraft", 5), false, "the skill's other name");
    S.load(host({ "LivingPlayer:trainMining": false }));
    assert.equal(S.policy({ ...rules, trains: () => false }).trains("fishing", 1), false, "a switch that is on allows no more than the account does");
    S.load(host());
});

test("a character never chooses a skill that is switched off, not even its favourite or the one it is at", () => {
    const catalogue = ["mining", "fishing"].map(s => ({ key: "skills/" + s, name: s, family: "skills" }));
    const registry = [{ family: "skills", offers: e => ({ activity: e.name }) }];
    const pick = () => Choices.choose(catalogue, { persona: { likes: { mining: 2 } }, levels: { mining: 5, fishing: 5 }, registry, seed: 1, now: 60000, committed: { key: "skills/mining", at: 0, minutes: 30 },
        rules: S.policy(Account.policy({ persona: { likes: { mining: 2 } }, build: "main" })) }).activity;
    S.load(host());
    assert.equal(pick(), "mining");
    S.load(host({ "LivingPlayer:trainMining": false }));
    assert.equal(pick(), "fishing");
    S.load(host({ "LivingPlayer:trainMining": false, "LivingPlayer:trainFishing": false }));
    assert.equal(pick(), null);
    S.load(host());
});

test("the Wilderness can be closed to everybody, and opens it to nobody whose account stays out", () => {
    S.load(host({ "LivingPlayer:wilderness": false }));
    assert.equal(S.policy(Account.policy({ build: "main" })).wilderness, false);
    S.load(host());
    assert.equal(S.policy(Account.policy({ build: "main" })).wilderness, true);
    assert.equal(S.policy(Account.policy({ build: "skiller" })).wilderness, false);
});

test("the panel is told which settings belong together, all in one message it can take", () => {
    S.load(host(), plugin.config);
    const rows = S.listed(), of = group => rows.filter(o => o.group === group).map(o => o.key);
    assert.deepEqual(of("Skills they may train"), SKILLS.map(keyOf));
    assert.deepEqual(of("What they may do").sort(), ["combat", "grandExchange", "members", "quests", "unfinishedQuests", "wilderness"]);
    assert.ok(rows.length <= 40 && rows.every(o => o.group), "the panel shows 40 at most");
    assert.ok(Buffer.byteLength(JSON.stringify({ type: "settings", rows })) < 12000, "the client's channel takes 16 KB");
    S.load(host());
});

// The server's world.local.json, as the server's own settings page writes it.
function store({ errors = [], broken } = {}) {
    const wrote = [];
    return { wrote, core: {
        WorldConfigStore: { read: () => ({ shipped: {}, local: {}, localHash: "h" + wrote.length, ...(broken ? { localError: broken } : {}) }),
            plan: (_layers, changes) => ({ nextLocal: changes, errors }), write: (dir, next, hash) => wrote.push([dir, next, hash]) },
        WorldConfigCatalog: { build: () => ({}) },
    } };
}
const opened = (s, values, more) => S.load({ ...host(values), core: s.core, ...more }, plugin.config);

test("a setting changed in the panel counts at once and is saved where the server panel saves it", () => {
    const s = store();
    opened(s, { "LivingPlayer:xpRate": 2 });
    assert.equal(S.get("xpRate"), 2);
    assert.match(S.change("xpRate", 5), /Experience rate: 5/);
    assert.equal(S.get("xpRate"), 5);
    assert.deepEqual(s.wrote, [["data/definitions", { pluginConfig: { "LivingPlayer:xpRate": 5 } }, "h0"]]);
    S.change("quests", false);
    assert.equal(S.questHeld(() => false)("dwarf_cannon"), true);
    assert.equal(S.listed().find(o => o.key === "quests").value, false);
    S.load(host());
});

test("a value the setting does not take changes nothing and says why", () => {
    const s = store();
    opened(s);
    for (const [key, value, why] of [["xpRate", 0, /at least 0.1/], ["xpRate", 5000, /at most 1000/], ["xpRate", "5", /number/], ["xpRate", NaN, /number/], ["starterCoins", 1.5, /whole/], ["maxCharacters", 10.5, /whole/],
        ["quests", "yes", /on or off/], ["starterSet", "gold", /one of/], ["namePrefix", "TooLongAName", /letters/], ["namePrefix", "", /letters/], ["namePrefix", "a<b", /letters/], ["constructor", 1, /no such/i], ["toString", 1, /no such/i], [null, 1, /no such/i]])
        assert.throws(() => S.change(key, value), why, key + " " + value);
    assert.deepEqual(s.wrote, []);
    assert.equal(S.get("xpRate"), 1);
    S.load(host());
});

test("a settings file the server cannot save leaves the setting as it was", () => {
    for (const s of [store({ broken: "Unexpected token" }), store({ errors: ["name: must be text"] })]) {
        opened(s);
        assert.throws(() => S.change("xpRate", 5), /world\.local\.json/);
        assert.equal(S.get("xpRate"), 1);
        assert.deepEqual(s.wrote, []);
    }
    S.load(host());
});

test("a development server, which restarts when that file changes, saves as it shuts down", () => {
    const s = store(), was = process.env.TSPS_RESTARTER; process.env.TSPS_RESTARTER = "nodemon";
    let stop;
    try {
        opened(s, {}, { onServerShutdown: f => { stop = f; } });
        S.change("xpRate", 5); S.change("quests", false);
        assert.equal(S.get("xpRate"), 5);
        assert.deepEqual(s.wrote, []);
        stop();
        assert.deepEqual(s.wrote.map(w => w[1]), [{ pluginConfig: { "LivingPlayer:xpRate": 5, "LivingPlayer:quests": false } }]);
        stop();
        assert.equal(s.wrote.length, 1);
    } finally { if (was === undefined) delete process.env.TSPS_RESTARTER; else process.env.TSPS_RESTARTER = was; S.load(host()); }
});
