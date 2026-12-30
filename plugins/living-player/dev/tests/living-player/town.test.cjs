"use strict";
// ::living and the owner's settings: permanent characters without editing a file, started by an administrator and by nobody else.
const test = require("node:test");
const assert = require("node:assert/strict");
const Settings = require("../../../../living-player/src/Settings.LivingPlayer");
const Town = require("../../../../living-player/src/Town.LivingPlayer");
const TOWN = require("../../../../living-player/plans/living-town.json");

/** A server with the bots plugin's control surface over plans in memory. */
function server(config = {}, { plans = [], online = 0, lacks = [] } = {}) {
    const h = { commands: {}, startup: [], calls: [], plans, running: new Set(), xp: [] };
    const answer = {
        plans: () => h.plans.map(p => ({ ...structuredClone(p), instances: h.running.has(p.id) ? [{ name: p.id + "_1" }] : [], deployed: h.running.has(p.id) })),
        "plan-save": e => { h.plans = [...h.plans.filter(p => p.id !== e.plan.id), structuredClone(e.plan)]; return e.plan; },
        "plan-update": e => { Object.assign(h.plans.find(p => p.id === e.id), structuredClone(e.changes)); return {}; },
        "plan-deploy": e => { h.running.add(e.id); return { bots: [], problems: [] }; },
        "plan-stop": e => { if (!h.running.delete(e.id)) throw new Error("not running"); return { instances: [e.id + "_1"], removed: Array.from({ length: online }, () => "x") }; },
    };
    const api = {
        core: { PlayerRights: { ADMINISTRATOR: "admin" } },
        getPluginConfig: (key, other) => config[key] ?? other,
        registerCommand: (name, handler, rights) => { h.commands[name] = { handler, rights }; },
        onServerStartup: f => h.startup.push(f), onCanGainExperience: f => h.xp.push(f),
        emitCustomEvent(name, event) {
            assert.equal(name, "bots:control");
            h.calls.push(event.action);
            try { event.result = answer[event.action](event); } catch (error) { event.error = error.message; }
        },
    };
    Settings.load(api);
    Town.register(api, { lacks: () => lacks });
    h.type = text => { const said = []; h.commands.living.handler({ player: { sendMessage: m => said.push(m) }, parts: ["living", ...text.split(" ").filter(Boolean)] }); return said.join("\n"); };
    h.count = () => (h.plans.find(p => p.id === Town.ID)?.rows ?? []).reduce((n, r) => n + r.count, 0);
    return h;
}

test("nothing logs in by itself: a fresh install starts no plan", () => {
    const h = server();
    for (const f of h.startup) f();
    assert.deepEqual(h.calls, []);
});

test("only administrators may use the command", () => {
    assert.equal(server().commands.living.rights, "admin");
});

test("add makes permanent characters and starts them; adding more keeps the ones there", () => {
    const h = server();
    assert.match(h.type("add 10"), /10/);
    const [row] = h.plans[0].rows;
    assert.deepEqual([row.script, row.count, row.persistent, row.setup.onboarded], ["living_player", 10, true, false]);
    assert.ok(h.running.has(Town.ID));
    h.type("add 5");
    assert.equal(h.count(), 15);
    assert.equal(h.plans[0].rows.length, 1, "the same row grows, so nobody is started again");
    assert.equal(h.calls.filter(c => c === "plan-deploy").length, 1);
});

test("a group larger than a plan's row is spread over rows, up to the owner's most", () => {
    const h = server({ "LivingPlayer:maxCharacters": 250 });
    assert.match(h.type("add 300"), /250/);
    assert.deepEqual(h.plans[0].rows.map(r => r.count), [100, 100, 50]);
    assert.match(h.type("add 1"), /most/i);
    assert.equal(h.count(), 250);
});

test("a nonsense number adds nobody and says how it is used", () => {
    const h = server();
    for (const word of ["add 0", "add -3", "add x", "add 1.5", "dance"]) assert.match(h.type(word), /::living add/);
    assert.equal(h.plans.length, 0);
});

test("remove takes some away, stop logs everyone out and add or start brings them back", () => {
    const h = server({}, { online: 7 });
    h.type("add 10"); h.type("remove 3");
    assert.equal(h.count(), 7);
    assert.match(h.type("stop"), /7/);
    assert.equal(h.running.size, 0);
    assert.equal(h.count(), 7, "they are kept");
    h.type("start");
    assert.ok(h.running.has(Town.ID));
    h.type("remove 50");
    assert.equal(h.running.size, 0, "with nobody left the plan does not run");
    assert.equal(h.plans[0].rows.length, 1, "a plan needs a row");
    assert.match(h.type("start"), /::living add/);
    h.type("add 2");
    assert.equal(h.count(), 2);
});

test("starting with the server is a choice, and brings back who was there", () => {
    const h = server({ "LivingPlayer:startWithServer": true });
    for (const f of h.startup) f();
    assert.equal(h.running.size, 0, "nobody has been added yet");
    h.type("add 4"); h.type("stop");
    for (const f of h.startup) f();
    assert.ok(h.running.has(Town.ID));
    assert.equal(h.count(), 4);
});

test("the starter set and the names are the owner's; characters already there are not started again for a change", () => {
    const config = {};
    const h = server(config);
    h.type("add 2");
    assert.deepEqual(h.plans[0].rows[0].setup.bank, TOWN.rows[0].setup.bank, "the set in the guide's plan");
    Object.assign(config, { "LivingPlayer:starterSet": "coins", "LivingPlayer:starterCoins": 1234, "LivingPlayer:namePrefix": "Townfolk of X" });
    h.type("add 1");
    assert.deepEqual(h.plans[0].rows.map(r => [r.count, r.prefix]), [[2, "Living"], [1, "Townfolk"]]);
    assert.deepEqual(h.plans[0].rows[1].setup.bank, [["Coins", 1234]]);
    config["LivingPlayer:starterSet"] = "none";
    h.type("add 1");
    assert.equal(h.plans[0].rows[2].setup.bank, undefined);
});

test("the experience rate is for Living Players alone", () => {
    const h = server({ "LivingPlayer:xpRate": 5 });
    const gain = name => { const e = { player: { getDisplayName: () => name }, multiplier: 2 }; for (const f of h.xp) f(e); return e.multiplier; };
    Settings.enter("Living 1");
    assert.equal(gain("Living 1"), 10);
    assert.equal(gain("A person"), 2);
    Settings.leave("Living 1");
    assert.equal(gain("Living 1"), 2);
});

test("status says how many there are and what is missing", () => {
    const h = server({}, { lacks: ["Living Data"] });
    assert.match(h.type("status"), /no characters/i);
    h.type("add 3");
    assert.match(h.type("status"), /3 characters.*running/i);
    assert.match(h.type("status"), /Living Data/);
});

test("an error from the bots plugin is said, not thrown", () => {
    const h = server();
    h.type("add 1"); h.type("stop");
    assert.match(h.type("stop"), /not running/);
});

test("status says the server has no Quest Helper once a character was told so, until one is answered", () => {
    const h = server();
    h.type("add 2");
    const off = { success: false, message: "Quest Helper did not answer: Quest Helper isn't enabled on this world. Tutorial Island and Recipe for Disaster guides still work." };
    assert.equal(Town.noteGuide(off), off, "the answer goes on to who asked");
    assert.match(h.type("status"), /Missing: Quest Helper/);
    Town.noteGuide({ success: false, message: "Quest Helper did not answer: no reply" });
    assert.match(h.type("status"), /Missing: Quest Helper/, "a slow answer says nothing either way");
    Town.noteGuide({ success: true });
    assert.doesNotMatch(h.type("status"), /Missing/);
});
