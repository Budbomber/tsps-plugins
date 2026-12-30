"use strict";
// Sdk.lookup finds a method on every SDK shape TSPS has had: flat, grouped (sdk.read, #8118), and client/data (#8544: sdk.client.read,
// sdk.data.server.skillMethods, old group names that throw naming the new path).
const test = require("node:test");
const assert = require("node:assert/strict");
const { lookup } = require("../../../../living-player/src/Sdk.LivingPlayer");

const fn = tag => function () { return tag; };

test("lookup: flat, grouped, and client/data SDKs all answer the same names", () => {
    const flat = { getInventory: fn("flat"), sendUseItem: fn("flat-write") };
    assert.equal(lookup(flat, "getInventory")(), "flat");
    assert.equal(lookup(flat, "useItem", ["write"])(), "flat-write");
    const grouped = { read: { getInventory: fn("grouped") }, write: { useItem: fn("grouped-write") }, actions: { openShop: fn("grouped-act") } };
    assert.equal(lookup(grouped, "getInventory")(), "grouped");
    assert.equal(lookup(grouped, "openShop", ["actions"])(), "grouped-act");
    const moved = name => { throw new Error("sdk." + name + " moved to sdk.client." + name); };
    const split = {
        client: { read: { getInventory: fn("client") }, queries: { projectileClear: fn("q") }, write: { useItem: fn("client-write") }, actions: { openShop: fn("client-act") } },
        data: { cache: { objectSites: fn("cache") }, db: { shops: fn("db") }, server: { skillMethods: fn("server"), npcClusters: fn("clusters") } },
        get read() { return moved("read"); }, get queries() { return moved("queries"); }, get write() { return moved("write"); }, get actions() { return moved("actions"); },
    };
    assert.equal(lookup(split, "getInventory")(), "client");
    assert.equal(lookup(split, "projectileClear")(), "q");
    assert.equal(lookup(split, "useItem", ["write"])(), "client-write");
    assert.equal(lookup(split, "openShop", ["actions"])(), "client-act");
    assert.deepEqual(["objectSites", "shops", "skillMethods", "npcClusters"].map(n => lookup(split, n)()), ["cache", "db", "server", "clusters"]);
    assert.equal(lookup(split, "nothingLikeThis"), undefined, "missing stays undefined");
});

test("TSPS main (#8544): the old group names throw on the raw SDK; adapt never touches them (live 2026-12-20: every bot failed 'sdk.read is sdk.client.read now')", () => {
    const { adapt } = require("../../../../living-player/src/Sdk.LivingPlayer.js");
    const raw = { getInventory: () => [], client: { read: { getSkills: () => ["ok"] }, write: { useItem: () => "clicked" }, actions: { walkTo: () => "walked" } }, data: { server: { npcClusters: () => ["c"] } } };
    for (const old of ["read", "write", "queries", "actions"]) Object.defineProperty(raw, old, { get() { throw new Error("sdk." + old + " is sdk.client." + old + " now"); } });
    const a = adapt({ sdk: raw });
    assert.strictEqual(a.grouped, true);
    assert.deepStrictEqual(a.sdk.getSkills(), ["ok"]);
    assert.strictEqual(a.sdk.write.useItem(), "clicked");
    assert.strictEqual(a.actions.walkTo(), "walked");
    assert.deepStrictEqual(a.sdk.npcClusters(), ["c"]);
    assert.deepStrictEqual(a.sdk.getInventory(), []);
});

test("the test tooling finds the SDK's script registry on both layouts, and an error inside the module is its own (T1)", () => {
    const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
    const { sdkFile, sdkModule } = require("../../scripts/tsps-sdk.cjs");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsps-sdk-"));
    try {
        const root = path.join(dir, "server/plugins/player-sdk");
        fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
        assert.throws(() => sdkFile("Script", dir), /No player SDK module Script/);
        fs.writeFileSync(path.join(root, "Script.PlayerSdk.js"), "module.exports = 'flat';");
        assert.equal(sdkModule("Script", dir), "flat");
        fs.writeFileSync(path.join(root, "runtime/Script.PlayerSdk.js"), "require('./not-there');");
        assert.equal(sdkFile("Script", dir), path.join(root, "runtime/Script.PlayerSdk.js"));
        assert.throws(() => sdkModule("Script", dir), /Cannot find module '\.\/not-there'/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    // The selected checkout itself: the registry every consumer uses.
    assert.equal(typeof sdkModule("Script").defineBotScript, "function");
});

// Bench 2026-12-28 (500 characters): nobody closed Quest Helper's panel, so every guide looked at stayed in its memory for half an hour,
// and it ran out after 65 minutes. The server's own runtime and the SDK's own action, with a stand-in for the Java side.
function guideWorld() {
    const path = require("node:path"), server = path.join(require("../../scripts/tsps-baseline.cjs").checkout(), "server/plugins");
    const Mirror = require(path.join(server, "player-sdk/client/mirror/ClientQuestHelper.PlayerSdk.js"));
    const { Actions } = require(path.join(server, "player-sdk/client/actions/QuestHelper.PlayerSdk.js"));
    const { QuestHelperRuntime } = require(path.join(server, "quests/questhelper/Runtime.QuestHelper.js"));
    const state = {}, held = new Set(), sent = [], world = { tick: 0 };
    const quest = { key: "cooks_assistant", name: "Cook's Assistant", varpId: 29, getStage: () => 1, isStarted: () => true, isComplete: () => false, varpValue: s => s };
    const player = { getAttribute: () => undefined, getInventory: () => ({ getItems: () => [] }), getEquipment: () => ({ getItems: () => [] }), getLocation: () => ({ getX: () => 3208, getY: () => 3214, getZ: () => 0 }), getUsername: () => "Bot" };
    const bridge = {
        catalog: async () => ({ quests: [{ questKey: quest.key, supported: true }], diagnostics: [] }),
        evaluate: async r => { held.add(r.session); return { protocol: 1, session: r.session, status: "active", activeStep: { id: "talk", text: ["Talk to the Cook."], targets: [] }, diagnostics: [] }; },
        close: async session => { held.delete(session); },
    };
    const runtime = new QuestHelperRuntime({ getQuests: () => [quest], bridge, send: (_p, data) => Mirror.accept(state, Buffer.from(JSON.stringify({ channel: "quest-helper", data })), world.tick) });
    const seen = () => ({ catalog: state.questHelper?.catalog ?? null, results: state.questHelper?.results ?? [], error: state.questHelper?.error ?? null });
    const client = {
        read: { tick: () => world.tick, getPlayer: () => ({ name: "Bot" }), getVarp: () => 0, getInterfaces: () => [], getQuestHelper: seen,
            getQuestHelperSnapshot: () => ({ varps: {}, varbits: {}, inventory: [], equipment: [], localPlayer: { index: 1, name: "Bot", x: 3208, y: 3214, plane: 0 }, npcs: [], objects: [], groundItems: [], widgets: [] }) },
        queries: {}, actions: {}, write: { questHelper: data => { sent.push(data); void runtime.receive(player, data); } },
    };
    const act = new Actions(); act.sdk = { client };
    act._waitUntil = async (done, ticks) => { for (let n = 0; n <= ticks; n++) { const got = done(); if (got) return got; world.tick++; await new Promise(r => setImmediate(r)); } return false; };
    client.actions.questHelper = act.questHelper.bind(act);
    const settle = async () => { for (let n = 0; n < 5; n++) await new Promise(r => setImmediate(r)); };
    return { ...require("../../../../living-player/src/Sdk.LivingPlayer").adapt({ sdk: { client } }), runtime, player, held, sent, settle, world };
}

test("the Quest Helper panel is shut when it is done with it: the server keeps no guide for it, and the next ask is answered at once", async () => {
    const w = guideWorld();
    w.closeGuide();
    assert.equal(w.sent.length, 0, "never opened: nothing to shut");
    assert.equal((await w.actions.questHelper("cooks_assistant")).success, true);
    assert.equal(w.held.size, 1);
    w.closeGuide(); await w.settle();
    assert.equal(w.held.size, 0, "the guide is let go");
    const count = w.sent.length;
    w.closeGuide();
    assert.equal(w.sent.length, count, "shut once");
    const again = await w.actions.questHelper("cooks_assistant");
    assert.equal(again.success, true, JSON.stringify(again));
    assert.equal(w.held.size, 1);
});

test("the player's own Quest Helper panel, opened since, is not shut with the character's", async () => {
    const w = guideWorld();
    await w.actions.questHelper("cooks_assistant");
    w.world.tick++;
    await w.runtime.receive(w.player, { type: "catalog", protocol: 1, session: "browser-1" }); await w.settle();
    const count = w.sent.length;
    w.closeGuide(); await w.settle();
    assert.equal(w.sent.length, count);
    assert.equal(w.runtime.players.get(w.player).session, "browser-1");
});

test("a step that is no quest's shuts the panel after it; a quest's step leaves it open for the next", () => {
    const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../../../living-player/src/LivingPlayer.plugin.js"), "utf8");
    assert.match(src, /finally \{ over\.done = true; \}\n\s+if \(preview\.life\?\.goal\?\.session !== "questing"\) ctx\.closeGuide\(\);/);
});
