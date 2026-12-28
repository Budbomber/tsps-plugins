"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const Package = require("../src/Package");
const Numbers = require("../src/Numbers");
const { share } = require("../src/Share");
const plugin = require("../StudioWorlds.plugin.js");

/** Objects of a square as the game writes them: [id, tile, shape and turn]. */
function objects(list) {
  const out = [];
  const put = (v) => { if (v < 128) out.push(v); else out.push(((v + 32768) >> 8) & 255, v & 255); };
  let was = -1;
  for (const id of [...new Set(list.map((o) => o[0]))].sort((a, b) => a - b)) {
    let step = id - was;
    while (step >= 32767) { put(32767); step -= 32767; }
    put(step);
    was = id;
    let last = 0;
    for (const [, place, look] of list.filter((o) => o[0] === id).sort((a, b) => a[1] - b[1])) { put(place - last + 1); out.push(look); last = place; }
    put(0);
  }
  put(0);
  return Buffer.from(out);
}
function placed(bytes) {
  let at = 0;
  const small = () => { const a = bytes[at]; if (a < 128) { at++; return a; } const v = bytes.readUInt16BE(at) - 32768; at += 2; return v; };
  const out = [];
  for (let id = -1; ;) {
    let step = 0;
    let part;
    do { part = small(); step += part; } while (part === 32767);
    if (!step) return out;
    id += step;
    let place = 0;
    for (let next = small(); next; next = small()) { place += next - 1; out.push([id, place, bytes[at++]]); }
  }
}
function pack(objectBytes, land = Buffer.from([1, 2, 3])) {
  const head = Buffer.alloc(24);
  head.writeInt32BE(objectBytes.length, 20);
  const size = Buffer.alloc(4);
  size.writeInt32BE(land.length);
  return Buffer.concat([head, objectBytes, size, land]);
}
const loc = (id, shape, more = {}) => ({ kind: "loc", id, baseId: null, fields: { name: "null", desc: "", models: [[1100000 + id]], types: [shape], actions: [], ...more } });
const REGION = (200 << 8) | 50;

function server(edit = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-worlds-"));
  const folder = path.join(root, "data/worlds/test");
  const files = {
    "objects.json": [loc(62000, 0), loc(62001, 18), loc(62002, 0), loc(65000, 10, { name: "Chest", actions: ["Open"], seqId: 60001 })],
    "models.json": [62000, 62001, 62002, 65000].map((id) => ({ id: 1100000 + id, data: "AA==" })),
    "animations.json": [{ id: 60001, name: "Chest", files: {} }],
    "items.json": [{ id: 60000, baseItemId: 1277, objType: { name: "Ember sword", model: 1200000 }, itemDef: { equipmentType: "WEAPON" } }],
    "creatures.json": [],
    "life.json": { spawns: [[51000, 200 * 64 + 5, 50 * 64 + 6, 0, 3, 0, -1, 0], [51000, 9, 9, 0, 3, 0, -1, 0]], talk: [], shops: [{ name: "Test shop", stock: [[60000, 1, 10], [995, 5, 10]] }], copies: [{ kind: "npc", id: 51000, baseId: 1, fields: { name: "Ann" } }], ports: [] },
  };
  const square = pack(objects([[62000, 0, 0], [62001, 0, 72], [62002, 65, 1], [65000, 70, 40], [1276, 90, 40]]));
  const state = { root, folder, files, world: { format: 1, id: "test", name: "Test", seed: 5, start: { x: 200 * 64 + 1, y: 50 * 64 + 1, z: 0 }, squares: [REGION], below: [], zones: [], counts: {} }, items: [], rows: [], config: {}, square };
  edit(state);
  fs.mkdirSync(path.join(folder, "squares"), { recursive: true });
  const all = { ...Object.fromEntries(Object.entries(state.files).map(([name, data]) => [name, Buffer.from(JSON.stringify(data))])), [`squares/${REGION}.pack`]: state.square };
  for (const [name, bytes] of Object.entries(all)) fs.writeFileSync(path.join(folder, name), bytes);
  fs.writeFileSync(path.join(folder, "world.json"), JSON.stringify({ ...state.world, files: Object.fromEntries(Object.entries(all).map(([name, bytes]) => [name, { size: bytes.length }])) }));

  const got = { rows: new Map(), items: null, models: [], squares: new Map(), spawns: [], commands: {}, startup: [], shops: [], custom: new Map() };
  class WEAPON {}
  WEAPON.WEAPON = "a weapon";
  const core = {
    CacheDefinitions: {
      getBaseCounts: () => ({ objects: 63934, npcs: 17000, items: 33000, seqs: 1 }),
      getCustomDefinitions: () => state.rows, getCustomItems: () => state.items, getCustomModels: () => got.models,
      registerCustomItems: (rows) => { got.items = rows; got.models = []; }, setCustomModels: (models) => { got.models = models; },
      registerCustomDefinitions: (rows, source) => { if (rows.length > 2) throw new Error("Cannot encode custom definitions"); got.rows.set(source, rows); },
    },
    ItemDefinition: { forId: () => ({ equipmentType: new WEAPON() }), registerCustom: (id, base, props) => got.custom.set(id, { base, props }) },
    NpcDefinition: { forId: () => ({}) }, WeaponInterfaces: {},
    ShopManager: { registerShop: (shop) => got.shops.push(shop) }, ShopDefinition: class { constructor(...given) { this.given = given; } },
  };
  const api = {
    core, getPluginConfig: (key, none) => state.config[key] ?? none, persistAttribute() {}, onPlayerLogin() {}, onBeforeNpcInteraction() {},
    onServerStartup: (run) => got.startup.push(run), registerCommand: (name, run) => { got.commands[name] = run; },
    registerDefinitionSource: (_, source) => { got.spawns = source.load(); },
    replaceMapRegionData: (region, terrain, bytes) => { got.squares.set(region, { terrain, objects: placed(bytes) }); return true; },
  };
  const lines = [];
  const { log, error } = console;
  const cwd = process.cwd;
  console.log = console.error = (line) => lines.push(line);
  process.cwd = () => root;
  try { plugin.register(api); got.startup.forEach((run) => run()); } finally { Object.assign(console, { log, error }); process.cwd = cwd; }
  return { ...got, log: lines.join("\n"), root };
}
const rowsOf = (got) => [...got.rows].filter(([source]) => source.startsWith("studio-worlds-objects")).flatMap(([, rows]) => rows);

test("a world is laid beside the game, on numbers the server can give out", () => {
  const got = server();
  const rows = rowsOf(got);
  assert.ok(rows.every((row) => row.id >= 63934 && row.id <= 65534), JSON.stringify(rows.map((row) => row.id)));
  const there = got.squares.get(REGION).objects;
  assert.equal(there.length, 5);
  assert.ok(there.some(([id]) => id === 1276), "an object of the game changed its number");
  // Whatever stands somewhere has a model for the way it is placed.
  for (const [id, , look] of there) if (id !== 1276) assert.ok(rows.find((row) => row.id === id).fields.types.includes(look >> 2), `${id} has no look for ${look >> 2}`);
  assert.equal(rows.find((row) => row.fields.name === "Chest").fields.seqId, -1);
  assert.match(got.log, /Go there with ::world/);
});

test("nobody stands on land that was not laid", () => assert.deepEqual(server().spawns.map((spawn) => spawn.x), [200 * 64 + 5]));

test("what the server has already keeps its number, and ours moves everywhere it is spoken of", () => {
  const got = server((s) => { s.items = [{ id: 60000, objType: { name: "The owner's" } }]; s.rows = [{ kind: "npc", id: 51000, baseId: 1, fields: {} }, { kind: "loc", id: 65000, baseId: 1, fields: {} }]; });
  assert.equal(got.items[0].objType.name, "The owner's");
  const sword = got.items[1].id;
  assert.notEqual(sword, 60000);
  assert.deepEqual(got.shops[0].given[3].map((entry) => entry.id), [sword, 995]);
  assert.equal(got.custom.get(sword).props.equipmentType, "a weapon");
  assert.notEqual(got.spawns[0].id, 51000);
  assert.ok(!rowsOf(got).some((row) => row.id === 65000));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(got.root, "data/saves/world-test-numbers.json"), "utf8")).items), ["60000"]);
});

test("the owner's cache editor counts, although it is read later", () => {
  const got = server((s) => { fs.mkdirSync(path.join(s.root, "data/definitions"), { recursive: true }); fs.writeFileSync(path.join(s.root, "data/definitions/custom-definitions.json"), JSON.stringify({ rows: [{ kind: "loc", id: 65000 }] })); });
  assert.ok(!rowsOf(got).some((row) => row.id === 65000));
});

test("an item keeps the number it was given here before", () => {
  const got = server((s) => { fs.mkdirSync(path.join(s.root, "data/saves"), { recursive: true }); fs.writeFileSync(path.join(s.root, "data/saves/world-test-numbers.json"), JSON.stringify({ items: { 60000: 61234 } })); });
  assert.equal(got.items[0].id, 61234);
});

test("a world that is not whole, or one too many, is said and nothing is changed", () => {
  const cut = server((s) => { s.world.format = 9; });
  assert.match(cut.log, /not loaded: .*format 9/);
  assert.equal(cut.squares.size, 0);
  const two = server((s) => { fs.mkdirSync(path.join(s.root, "data/worlds/other"), { recursive: true }); fs.writeFileSync(path.join(s.root, "data/worlds/other/world.json"), "{}"); });
  assert.match(two.log, /there are 2 worlds/);
  assert.equal(two.items, null);
  assert.match(server((s) => { s.config.world = "gone"; }).log, /there is no world "gone"/);
});

test("scenery that is alike shares a number, one that can be clicked does not", () => {
  const units = share([loc(1, 0), loc(2, 18), loc(3, 0), loc(4, 12, { clipType: 1 }), loc(5, 13, { actions: ["Open"] })]);
  assert.deepEqual(units.map((unit) => unit.ids), [[1, 2], [3], [4], [5]]);
  assert.deepEqual(units[0].row.fields.types, [0, 18]);
});

test("a shut door and its open leaf stay next to each other", () => {
  const out = Numbers.allot([100, 7, 8], { first: 50, last: 60, taken: new Set([51]), runs: [[7, 8]] });
  assert.equal(out.get(8), out.get(7) + 1);
});

test("when numbers run out the last are left out of the square", () => {
  const map = Numbers.allot([5, 6], { first: 50, last: 50, taken: [] });
  assert.deepEqual([...map], [[5, 50]]);
  assert.deepEqual(placed(Numbers.renumber(objects([[5, 1, 0], [6, 2, 0], [40000, 3, 4]]), map, new Set([5, 6]))), [[50, 1, 0], [40000, 3, 4]]);
});

test("a square comes apart into its objects and its land", () => assert.deepEqual([...Package.unpack(pack(Buffer.from([0]), Buffer.from([9, 8]))).terrain], [9, 8]));

test("a creature's mind picks its attacks, and special ones when it is time", () => {
  const { creatureOf } = require("../src/Creature");
  const got = {};
  const hit = { id: "hit", style: "melee", when: "usual", maxHit: 1, range: 1, speed: 4, anim: -1, cast: -1, shot: -1, impact: -1, lands: "aimed" };
  class CombatMethod {}
  const names = new Proxy({ CombatMethod, CombatType: { MELEE: "melee", RANGED: "ranged", MAGIC: "magic" }, CacheDefinitions: { registerCustomDefinitions() {} }, World: { getProcessCycle: () => 1 } }, { get: (all, key) => all[key] ?? class {} });
  const api = new Proxy({ core: names, registerNpcCombatMethodProvider: (ids, Method) => Object.assign(got, { ids, Method }) }, { get: (all, key) => all[key] ?? (() => {}) });
  creatureOf({ id: 51000, name: "Rat", source: "x", stats: { hitpoints: 5 }, attacks: [hit], fights: { temper: "back", sight: 4, mix: "any", misses: 3, shout: "", pray: "", hits: 0, respawn: 25 }, options: ["Attack"], talk: [], drops: [], spawns: [], shop: null, models: [], definition: {} }).register(api);
  const npc = { getHitpoints: () => 5, setHeadIcon() {} };
  assert.deepEqual(got.ids, [51000]);
  assert.equal(new got.Method(npc).choose(npc, null).id, "hit");
});
