"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const zlib = require("node:zlib");
const Pack = require("../src/Pack");
const Choose = require("../src/Choose");
const Motion = require("../src/Motion");
const Numbers = require("../src/Numbers");
const { share } = require("../src/Share");
const plugin = require("../TspsStudio.plugin.js");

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
/** Where the plugin puts that square of a world: within what a client can draw. */
const LAID = (76 << 8) | 182;

/** An animation of two frames that share a picture, on a skeleton of its own. */
const SEQ = Buffer.from([1, 0, 2, 0, 4, 0, 4, 0, 0, 0, 0, 117, 48, 117, 48, 0]).toString("base64");
const FRAME = Buffer.from([117, 48, 1, 0]).toString("base64");
const moving = (id, name) => ({ id, name, seq: SEQ, frames: { 0: FRAME }, skeletons: { 30000: "AQAA" } });
const WORLD = () => ({
  id: "test", name: "Test", things: [], world: { seed: 5, start: { x: 200 * 64 + 1, y: 50 * 64 + 1, z: 0 }, squares: [REGION], below: [], zones: [] },
  lists: {
    objects: [loc(62000, 0), loc(62001, 18), loc(62002, 0), loc(65000, 10, { name: "Chest", actions: ["Open"], seqId: 60001 })],
    models: [62000, 62001, 62002, 65000].map((id) => ({ id: 1100000 + id, data: "AA==" })),
    animations: [moving(60001, "chest")],
    items: [{ id: 60000, baseItemId: 1277, objType: { name: "Ember sword", model: 1200000 }, itemDef: { equipmentType: "WEAPON", attackAnim: 60001 } }],
    life: { spawns: [[51000, 200 * 64 + 5, 50 * 64 + 6, 0, 3, 0, -1, 0], [51000, 9, 9, 0, 3, 0, -1, 0]], talk: [], shops: [{ name: "Test shop", stock: [[60000, 1, 10], [995, 5, 10]] }], copies: [{ kind: "npc", id: 51000, baseId: 1, fields: { name: "Ann" } }], ports: [] },
  },
  squares: { [REGION]: pack(objects([[62000, 0, 0], [62001, 0, 72], [62002, 65, 1], [65000, 70, 40], [1276, 90, 40]])) },
});
/** Things without a world: an object the owner places, a graphic that moves, and an arena with the object in it. */
const THINGS = () => ({
  id: "things", name: "Things", things: [{ project: "chest", kind: "object", name: "Chest", id: 65000 }, { project: "den", kind: "arena", name: "Den" }],
  lists: {
    objects: [loc(65000, 10, { name: "Chest" })], models: [{ id: 1165000, data: "AA==" }, { id: 1300000, data: "AA==" }], animations: [moving(60001, "puff")],
    graphics: [{ id: 60001, name: "puff", model: 1300000, anim: 60001, rest: "AA==" }],
    rooms: [{ id: "den", word: "den", name: "Den", square: REGION, player: [1, 1], boss: [5, 5], terrain: zlib.deflateSync(Buffer.from([1])).toString("base64"), objects: zlib.deflateSync(objects([[65000, 70, 40]])).toString("base64") }],
  },
});
const filesOf = ({ lists, squares = {}, ...about }, format = 1) => {
  const all = { ...Object.fromEntries(Object.entries(lists).map(([name, data]) => [`${name}.json`, Buffer.from(JSON.stringify(data))])), ...Object.fromEntries(Object.entries(squares).map(([region, bytes]) => [`squares/${region}.pack`, bytes])) };
  return { "pack.json": Buffer.from(JSON.stringify({ format, ...about, files: Object.fromEntries(Object.entries(all).map(([name, bytes]) => [name, { size: bytes.length }])) })), ...all };
};
/** A zip as the Studio writes one. */
function zip(files) {
  const out = [];
  const list = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const body = zlib.deflateRawSync(data);
    const head = Buffer.alloc(30);
    const row = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0);
    row.writeUInt32LE(0x02014b50, 0);
    for (const [bytes, from] of [[head, 8], [row, 10]]) { bytes.writeUInt16LE(8, from); bytes.writeUInt32LE(body.length, from + 10); bytes.writeUInt32LE(data.length, from + 14); bytes.writeUInt16LE(name.length, from + 18); }
    row.writeUInt32LE(at, 42);
    out.push(head, Buffer.from(name), body);
    list.push(row, Buffer.from(name));
    at += 30 + name.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length / 2, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...out, ...list, end]);
}

function server(edit = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tsps-studio-"));
  const studio = path.join(root, "data/studio");
  const state = { root, studio, packs: [WORLD()], items: [], rows: [], models: [], config: {}, squares: new Set(), edited: new Set(), files: {} };
  edit(state);
  fs.mkdirSync(studio, { recursive: true });
  for (const one of state.packs) for (const [name, bytes] of Object.entries(filesOf(one, state.format))) {
    const file = path.join(studio, one.id, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  }
  for (const [name, bytes] of Object.entries(state.files)) fs.writeFileSync(path.join(studio, name), bytes);

  const got = { rows: new Map(), items: state.items, models: state.models, squares: new Map(), spawns: [], commands: {}, startup: [], login: [], shops: [], custom: new Map(), sent: [], moves: null, read: new Map(), maps: { getRegion: (region) => (state.squares.has(region) ? {} : null) } };
  class WEAPON {}
  WEAPON.WEAPON = "a weapon";
  const cache = {
    customSequences: new Map([[60001, { name: "the_editors" }]]), customSpotanims: new Map(), customSequenceData: new Map(),
    getBaseCounts: () => ({ objects: 63934, npcs: 17000, items: 33000, seqs: 1 }),
    hasDefinition: (kind, id) => (kind === "seq" ? cache.customSequences : cache.customSpotanims).has(id),
    getCustomDefinitions: () => state.rows, getCustomItems: () => got.items, getCustomModels: () => got.models,
    registerCustomItems: (rows) => { got.items = rows; got.models = []; }, setCustomModels: (models) => { got.models = models; },
    registerCustomDefinitions: (rows, source) => { if (rows.length > 2) throw new Error("Cannot encode custom definitions"); got.rows.set(source, rows); },
    registerCustomAnimations: (seqs, spots) => { got.moves = { seqs, spots }; cache.customSequences = new Map(seqs.map((row) => [row.id, row])); cache.customSpotanims = new Map(spots.map((row) => [row.id, row])); cache.customSequenceData = new Map(); },
  };
  const core = new Proxy({
    CacheDefinitions: cache, encodeContentData: (_, sets) => Buffer.from(JSON.stringify(sets)),
    ItemDefinition: { forId: () => ({ equipmentType: new WEAPON() }), registerCustom: (id, base, props) => got.custom.set(id, { base, props }) },
    NpcDefinition: { forId: () => ({}) }, WeaponInterfaces: {}, PlayerRights: {},
    // As TSPS has them: it looks in the game's own map, and remembers what it found the first time.
    CacheMaps: got.maps, readTemplateRegion: (region) => got.maps.getRegion(region), getTemplateRegion: (region) => { if (!got.read.has(region)) got.read.set(region, core.readTemplateRegion(region)); return got.read.get(region); },
    MapRegionReplacementManager: { getReplacementMapData: (region) => (got.squares.has(region) || state.edited.has(region) ? { terrainData: new Uint8Array(1), objectData: null } : null), sendReplacementToPlayer: (player, region) => got.sent.push(region) },
    ShopManager: { registerShop: (shop) => got.shops.push(shop) }, ShopDefinition: class { constructor(...given) { this.given = given; } },
  }, { get: (all, key) => all[key] ?? class {} });
  const api = new Proxy({
    core, getPluginConfig: (key, none) => state.config[key] ?? none, onPlayerLogin: (run) => got.login.push(run),
    onServerStartup: (run) => got.startup.push(run), registerCommand: (name, run) => { got.commands[name] = run; },
    registerDefinitionSource: (_, source) => { got.spawns = source.load(); },
    replaceMapRegionData: (region, terrain, bytes) => { got.squares.set(region, { terrain, objects: placed(Buffer.from(bytes)) }); return true; },
  }, { get: (all, key) => all[key] ?? (() => {}) });
  const lines = [];
  const { log, error } = console;
  const cwd = process.cwd;
  console.log = console.error = (line) => lines.push(line);
  process.cwd = () => root;
  try { plugin.register(api); got.startup.forEach((run) => run()); } finally { Object.assign(console, { log, error }); process.cwd = cwd; }
  return { ...got, cache, log: lines.join("\n"), root };
}
const saved = (got, id = "test") => JSON.parse(fs.readFileSync(path.join(got.root, `data/saves/studio-${id}-numbers.json`), "utf8"));
const rowsOf = (got) => [...got.rows].filter(([source]) => /^tsps-studio-.*-objects/.test(source)).flatMap(([, rows]) => rows);

test("a world is laid beside the game, on numbers the server can give out", () => {
  const got = server();
  const rows = rowsOf(got);
  assert.ok(rows.every((row) => row.id >= 63934 && row.id <= 65534), JSON.stringify(rows.map((row) => row.id)));
  const there = got.squares.get(LAID).objects;
  assert.equal(there.length, 5);
  assert.ok(there.some(([id]) => id === 1276), "an object of the game changed its number");
  // Whatever stands somewhere has a model for the way it is placed.
  for (const [id, , look] of there) if (id !== 1276) assert.ok(rows.find((row) => row.id === id).fields.types.includes(look >> 2), `${id} has no look for ${look >> 2}`);
  const move = rows.find((row) => row.fields.name === "Chest").fields.seqId;
  assert.notEqual(move, 60001, "the cache editor has an animation of that number");
  assert.equal(got.custom.get(60000).props.attackAnim, move);
  assert.deepEqual([...got.cache.customSequences.keys()], [60001, move], "the editor's own animation is gone");
  assert.match(got.log, /Go there with ::world/);
});

test("nobody stands on land that was not laid", () => assert.deepEqual(server().spawns.map((spawn) => spawn.x), [76 * 64 + 5]));

test("what the server has already keeps its number, and ours moves everywhere it is spoken of", () => {
  const got = server((s) => { s.items = [{ id: 60000, objType: { name: "The owner's" } }]; s.rows = [{ kind: "npc", id: 51000, baseId: 1, fields: {} }, { kind: "loc", id: 65000, baseId: 1, fields: {} }]; });
  assert.equal(got.items[0].objType.name, "The owner's");
  const sword = got.items[1].id;
  assert.notEqual(sword, 60000);
  assert.deepEqual(got.shops[0].given[3].map((entry) => entry.id), [sword, 995]);
  assert.equal(got.custom.get(sword).props.equipmentType, "a weapon");
  assert.notEqual(got.spawns[0].id, 51000);
  assert.ok(!rowsOf(got).some((row) => row.id === 65000));
  assert.deepEqual(Object.keys(saved(got).items), ["60000"]);
});

test("the owner's cache editor counts, although it is read later", () => {
  const got = server((s) => { fs.mkdirSync(path.join(s.root, "data/definitions"), { recursive: true }); fs.writeFileSync(path.join(s.root, "data/definitions/custom-definitions.json"), JSON.stringify({ rows: [{ kind: "loc", id: 65000 }] })); });
  assert.ok(!rowsOf(got).some((row) => row.id === 65000));
});

test("everything keeps the number it was given here before, or saved squares would show other objects", () => {
  const first = server((s) => { s.rows = [{ kind: "loc", id: 65000, baseId: 1, fields: {} }]; });
  const was = saved(first);
  assert.notEqual(was.objects[65000], 65000);
  // What was in the way is gone since.
  const again = server((s) => { fs.mkdirSync(path.join(s.root, "data/saves"), { recursive: true }); fs.writeFileSync(path.join(s.root, "data/saves/studio-test-numbers.json"), JSON.stringify({ ...was, items: { 60000: 61234 } })); });
  assert.equal(again.items[0].id, 61234);
  assert.deepEqual(saved(again).objects, was.objects);
  assert.deepEqual(again.squares.get(LAID).objects, first.squares.get(LAID).objects);
});

test("a pack that is not whole is said and left out, and the others still load", () => {
  const cut = server((s) => { s.format = 9; });
  assert.match(cut.log, /test was not loaded: .*format 9/);
  assert.equal(cut.squares.size, 0);
  const short = server((s) => { s.packs = [THINGS()]; s.files["cut.zip"] = zip(filesOf(WORLD())).subarray(0, 300); });
  assert.match(short.log, /cut\.zip was not loaded: it is cut short/);
  assert.match(short.log, /Things \(things\): 1 object, 1 animation, 1 graphic, 1 arena/);
});

test("of two worlds the owner chooses one, and things without a world load beside it", () => {
  const two = (config) => server((s) => { s.packs = [WORLD(), { ...WORLD(), id: "other", name: "Other" }, THINGS()]; s.config = config; });
  const none = two({});
  assert.match(none.log, /there are 2 worlds \(other, test\) and none is loaded/);
  assert.match(none.log, /Things \(things\)/);
  assert.match(two({ world: "other" }).log, /Other \(other\).*::world/);
  assert.match(two({ world: "gone" }).log, /there is no world "gone"/);
});

test("its settings are ones TSPS shows: named after the plugin, each with one default", () => {
  const { name, config } = plugin;
  assert.deepEqual(Object.keys(config), [...Choose.KINDS, "leaveOut", "world", "open"].map((key) => `${name}:${key}`));
  for (const setting of Object.values(config)) {
    assert.ok(setting.label && setting.help);
    assert.notEqual(setting.default === undefined, setting.defaultText === undefined);
  }
});

test("a pack that comes later takes no number and no square that another had here before", () => {
  const first = server((s) => { s.packs = [THINGS()]; });
  const was = saved(first, "things");
  const keep = (s) => { fs.mkdirSync(path.join(s.root, "data/saves"), { recursive: true }); fs.writeFileSync(path.join(s.root, "data/saves/studio-things-numbers.json"), JSON.stringify(was)); };
  // "a" is read before "things" and asks for the very same numbers.
  const both = server((s) => { s.packs = [{ ...THINGS(), id: "a", name: "A" }, THINGS()]; keep(s); });
  for (const kind of ["objects", "seqs", "spots", "rooms"]) {
    assert.ok(Object.keys(was[kind]).length, kind);
    assert.deepEqual(saved(both, "things")[kind], was[kind]);
    const theirs = new Set(Object.values(was[kind]));
    assert.ok(Object.values(saved(both, "a")[kind]).every((id) => !theirs.has(id)), kind);
  }
  assert.doesNotMatch(both.log, /another number than before/);
});

test("items of a pack that was taken away keep their numbers, for whoever still owns them", () => {
  const got = server((s) => {
    fs.mkdirSync(path.join(s.root, "data/saves"), { recursive: true });
    fs.writeFileSync(path.join(s.root, "data/saves/studio-gone-numbers.json"), JSON.stringify({ items: { 1: 60000 } }));
  });
  assert.ok(!Object.values(saved(got).items).includes(60000));
});

/** Something of every kind, where one needs another. */
const MIXED = () => {
  const all = THINGS();
  all.lists.objects.push(loc(65010, 10, { name: "Lamp", seqId: 60002 }));
  all.lists.models.push({ id: 1165010, data: "AA==" });
  all.lists.animations.push(moving(60002, "lamp"), moving(60003, "swing"), moving(60004, "wave"));
  all.lists.items = [{ id: 60000, baseItemId: 1277, objType: { name: "Ember sword", model: 1300000 }, itemDef: { attackAnim: 60003 } }];
  return all;
};
const mixed = (config) => server((s) => { s.packs = [MIXED()]; s.config = config; });
const names = (got) => (got.moves?.seqs ?? []).map((row) => row.name).filter((name) => name !== "the_editors").sort();

test("each kind can be turned off, and what something else needs still loads", () => {
  assert.deepEqual(names(mixed({})).length, 4);

  const bare = mixed({ objects: false });
  assert.deepEqual(rowsOf(bare).map((row) => row.fields.name), ["Chest"], "the arena needs the chest, and nothing needs the lamp");
  assert.equal(bare.squares.size, 1);
  assert.ok(!bare.models.some(({ id }) => id === 1165010), "players would load a model nobody can see");
  assert.equal(rowsOf(mixed({ objects: false, arenas: false })).length, 0);

  const still = mixed({ animations: false });
  assert.equal(names(still).length, 3, "the wave is the only one nobody uses");
  assert.equal(names(mixed({ animations: false, items: false, graphics: false, objects: false })).length, 0);

  const none = mixed({ items: false });
  assert.equal(none.items.length, 0);
  assert.match(none.log, /turned off in the settings: items/);
  assert.equal(mixed({ arenas: false }).commands.den, undefined);
  assert.equal((mixed({ graphics: false }).moves?.spots ?? []).length, 0);
});

test("a world without items or creatures still stands, and without worlds nothing of it is there", () => {
  const poor = server((s) => { s.config = { items: false }; });
  assert.equal(poor.squares.size, 1);
  assert.deepEqual(poor.shops[0].given.find(Array.isArray).map(({ id }) => id), [995]);
  const empty = server((s) => { s.config = { creatures: false }; });
  assert.equal(empty.squares.size, 1);
  assert.equal(empty.spawns.length, 0);
  const none = server((s) => { s.packs = [WORLD(), THINGS()]; s.config = { worlds: false }; });
  assert.ok(!none.squares.has(LAID) || !none.commands.world);
  assert.match(none.log, /Things \(things\)/);
  assert.doesNotMatch(none.log, /Test \(test\)/);
});

test("a file can be left out by its name, and what is turned off gets its numbers back", () => {
  const got = server((s) => { s.packs = [WORLD(), THINGS()]; s.config = { leaveOut: "Things.zip, nothing" }; });
  assert.match(got.log, /Test \(test\)/);
  assert.doesNotMatch(got.log, /Things \(things\)/);
  assert.match(got.log, /there is no file "nothing" to leave out/);

  const file = "data/saves/studio-things-numbers.json";
  const was = { items: { 60000: 60007, 60001: 60000 } };
  const off = server((s) => { s.packs = [MIXED()]; s.config = { items: false }; fs.mkdirSync(path.join(s.root, "data/saves"), { recursive: true }); fs.writeFileSync(path.join(s.root, file), JSON.stringify(was)); });
  assert.deepEqual(saved(off, "things").items, was.items);
});

test("the glow of an item follows its model to another number", () => {
  const got = server((s) => {
    s.models = [{ id: 1200000, data: "AA==" }];
    const one = WORLD();
    one.lists.items[0].visuals = { version: 1, models: [{ modelId: 1200000, particles: [] }] };
    one.lists.models.push({ id: 1200000, data: "AQ==" });
    s.packs = [one];
  });
  const { visuals, objType } = got.items.at(-1);
  assert.notEqual(objType.model, 1200000);
  assert.equal(visuals.models[0].modelId, objType.model);
});

test("a zip loads as its folder does, also with a folder around it", () => {
  const plain = server((s) => { s.packs = [THINGS()]; });
  for (const around of ["", "things/"]) {
    const got = server((s) => { s.packs = []; s.files["things.zip"] = zip(Object.fromEntries(Object.entries(filesOf(THINGS())).map(([name, bytes]) => [around + name, bytes]))); });
    assert.deepEqual(rowsOf(got), rowsOf(plain));
    assert.deepEqual([...got.squares.keys()], [...plain.squares.keys()]);
  }
});

test("two packs with the same numbers both get their own", () => {
  const got = server((s) => { s.packs = [WORLD(), THINGS()]; });
  const chests = rowsOf(got).filter((row) => row.fields.name === "Chest");
  assert.equal(new Set(chests.map((row) => row.id)).size, 2);
  const seqs = got.moves.seqs.map((row) => row.id);
  assert.equal(new Set(seqs).size, 2);
  got.login.forEach((run) => run({ player: { getPacketSender: () => ({ sendContentData: (_, sets) => got.sent.push(...sets) }), getAttribute() {} } }));
  const rows = got.sent.flatMap((set) => set.rows);
  assert.ok(!rows.some((row) => row.kind === "reset"), "players would lose the cache editor's animations");
  const [one, other] = rows.filter((row) => row.kind === "seq");
  assert.notEqual(one.group, other.group);
  const [mine, theirs] = [one, other].map((row) => Object.keys(row.framemaps)[0]);
  assert.notEqual(mine, theirs, "two skeletons under one number");
  assert.equal(Buffer.from(other.frames[0], "base64").readUInt16BE(0), Number(theirs));
});

test("a world lies where clients draw it, and leaves the game's own squares alone", () => {
  const got = server();
  assert.deepEqual([...got.squares.keys()], [LAID]);
  assert.ok(LAID >> 8 < 100 && (LAID & 0xff) < 200, "no client draws a square there");
  // Who stands in it moves with it; who would stand on no land is left out.
  assert.deepEqual(got.spawns.map(({ x, y }) => [x, y]), [[76 * 64 + 5, 182 * 64 + 6]]);
  const full = server((s) => { s.squares = new Set([LAID]); });
  assert.equal(full.squares.size, 0);
  assert.match(full.log, /1 of its squares.*left to the game's own map/);
});

test("an arena takes a square that nothing is on, holds our objects, and stays there", () => {
  const got = server((s) => { s.packs = [THINGS()]; s.squares = new Set([REGION, REGION + 1]); });
  assert.deepEqual([...got.squares.keys()], [REGION + 2]);
  const chest = rowsOf(got)[0].id;
  assert.deepEqual(got.squares.get(REGION + 2).objects, [[chest, 70, 40]]);
  assert.equal(saved(got, "things").rooms.den, REGION + 2);
  // It opens: TSPS has read the square, though the game's own map has none there, and looks in that map again afterwards.
  assert.ok(got.read.get(REGION + 2));
  assert.equal(got.maps.getRegion(REGION + 2), null);
  // Saved in the map editor since: that is what is there.
  const edited = server((s) => { s.packs = [THINGS()]; s.squares = new Set([REGION, REGION + 1]); s.edited = new Set([REGION + 2]); fs.mkdirSync(path.join(s.root, "data/saves"), { recursive: true }); fs.writeFileSync(path.join(s.root, "data/saves/studio-things-numbers.json"), JSON.stringify(saved(got, "things"))); });
  assert.equal(edited.squares.size, 0);
});

test("a graphic is pointed at its model and animation here", () => {
  assert.deepEqual([...Buffer.from(Motion.spotOf({ rest: "BACAAA==" }, 1300000, 60002), "base64")], [3, 0, 19, 214, 32, 2, 234, 98, 4, 0, 128, 0]);
});

test("an animation too large for a packet goes in parts that hold all its frames", () => {
  const frames = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, "AAAA"]));
  const rows = Motion.parts((row) => Object.keys(row.frames).length <= 4, { kind: "seq", id: 1, name: "a", group: 9, data: "", frames });
  assert.deepEqual(rows.map((row) => row.kind), ["seq", "frames", "frames"]);
  assert.equal(rows[0].parts, 3);
  assert.deepEqual(Object.assign({}, ...rows.map((row) => row.frames)), frames);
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

test("a square comes apart into its objects and its land", () => assert.deepEqual([...Pack.unpack(pack(Buffer.from([0]), Buffer.from([9, 8]))).terrain], [9, 8]));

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
