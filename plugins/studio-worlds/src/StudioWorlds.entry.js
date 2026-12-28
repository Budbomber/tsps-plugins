"use strict";
const fs = require("fs");
const path = require("path");
const Package = require("./Package");
const Numbers = require("./Numbers");
const { share } = require("./Share");
const { creatureOf } = require("./Creature");
const Life = require("./Life");
const Travel = require("./Travel");

/**
 * Loads a world made in TSPS Studio beside the OSRS map. Nothing of the game is replaced: the world lies on map squares
 * the game does not use, and whatever number something else on this server has already, ours moves away from.
 */
const NAME = "StudioWorlds";
const SOURCE = "studio-worlds";
const MODELS = 1000000;
const ITEM_MODELS = /^(model|(?:male|female)(?:Head)?Model[12]?)$/;

const config = {
  world: { type: "string", label: "World", help: "The folder in server/data/worlds to load. Leave empty when there is only one.", default: "" },
  open: { type: "boolean", label: "Open to players", help: "Off: ::world is closed, and whoever is still there is taken home at login.", default: true },
};

/** What the owner made in the cache editor. It is registered after the plugins of the hub, so its numbers are read from its file. */
function editorsOwn(root) {
  const file = path.join(root, "data/definitions/custom-definitions.json");
  if (!fs.existsSync(file)) return { rows: [], assets: [] };
  const { rows = [], assets = [] } = JSON.parse(fs.readFileSync(file, "utf8"));
  return { rows, assets };
}

/** One packet holds so much; what does not fit goes in two, each under a source of its own. */
function registerRows(cache, rows, source) {
  if (!rows.length) return;
  try {
    cache.registerCustomDefinitions(rows, source);
  } catch (error) {
    if (rows.length < 2 || !/^Cannot encode/.test(error.message)) throw error;
    const half = rows.length >> 1;
    registerRows(cache, rows.slice(0, half), `${source}a`);
    registerRows(cache, rows.slice(half), `${source}b`);
  }
}

/** Which numbers items had here before: players own things with those numbers. */
function remembered(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).items ?? {};
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error(`${file} cannot be read (${error.message}). It says which items players own, so nothing is loaded without it: restore it, or delete it if nobody owns anything of this world`);
  }
}

function load(api, root) {
  const { core } = api;
  const cache = core.CacheDefinitions;
  const worlds = path.join(root, "data/worlds");
  const id = Package.choose(worlds, String(api.getPluginConfig("world", "") ?? "").trim());
  if (!id) {
    console.log(`[${SOURCE}] no world yet: make one in TSPS Studio and put its folder in ${worlds}`);
    return;
  }
  const pack = Package.read(worlds, id);
  const { world, life } = pack;
  const notes = [];

  // ---- What is taken here already.
  const counts = cache.getBaseCounts?.() ?? { objects: 0, npcs: 0, items: 0 };
  const editor = editorsOwn(root);
  const others = [...cache.getCustomDefinitions(), ...editor.rows];
  const taken = (kind) => new Set(others.filter((row) => row.kind === kind).map((row) => row.id));
  const itemsHere = cache.getCustomItems();
  const modelsHere = cache.getCustomModels();

  // ---- Models.
  const models = new Map();
  for (const model of [...pack.models, ...pack.creatures.flatMap((creature) => creature.models ?? [])]) models.set(model.id, model.data);
  const modelTaken = new Set([...modelsHere, ...editor.assets.filter((asset) => asset.kind === "model")].map((model) => model.id));
  const modelTo = Numbers.allot([...models.keys()], { first: MODELS, last: 0x7ffffffe, taken: modelTaken });
  const modelOf = (n) => modelTo.get(n) ?? n;

  // ---- Items keep the number they have been given here once.
  const memory = path.join(root, "data/saves", `world-${id}-numbers.json`);
  const itemTo = Numbers.allot(pack.items.map((item) => item.id), {
    first: Math.max(Numbers.FIRST, counts.items), last: Numbers.LAST_ITEM, before: remembered(memory),
    taken: new Set([...taken("item"), ...itemsHere.map((item) => item.id)]),
  });
  const itemOf = (n) => itemTo.get(n) ?? n;
  const items = pack.items.filter((item) => itemTo.has(item.id)).map(({ models: own, ...item }) => ({
    ...item, id: itemOf(item.id),
    objType: Object.fromEntries(Object.entries(item.objType).map(([key, value]) => [key, ITEM_MODELS.test(key) ? modelOf(value) : value])),
  }));

  // ---- Creatures, and those who sell.
  const people = [...pack.creatures.map((creature) => creature.id), ...life.copies.map((copy) => copy.id)];
  const npcTo = Numbers.allot(people, { first: Math.max(Numbers.FIRST, counts.npcs), last: Numbers.LAST, taken: taken("npc") });
  const npcOf = (n) => npcTo.get(n) ?? n;
  const goods = (list) => list.map((entry) => ({ ...entry, id: itemOf(entry.id) }));
  const creatures = pack.creatures.filter((creature) => npcTo.has(creature.id)).map(({ models: _, ...creature }) => {
    const { definition } = creature;
    const fields = { ...definition.fields };
    for (const key of ["modelIds", "chatheadModelIds"]) if (Array.isArray(fields[key])) fields[key] = fields[key].map(modelOf);
    return {
      ...creature, id: npcOf(creature.id), models: [], drops: goods(creature.drops),
      shop: creature.shop && { ...creature.shop, stock: goods(creature.shop.stock) },
      definition: { ...definition, id: npcOf(definition.id), fields },
    };
  });

  // ---- Objects: what is seen most gets a number first, should there be too few.
  const squares = new Map(world.squares.map((region) => [region, pack.square(region)]));
  const known = new Set(pack.objects.map((row) => row.id));
  const seen = new Map();
  for (const { objects } of squares.values()) Numbers.count(objects, known, seen);
  const moves = new Set(pack.animations.map((animation) => animation.id));
  const rows = pack.objects.filter((row) => seen.has(row.id)).map((row) => ({ ...row, fields: {
    ...row.fields,
    ...(row.fields.models ? { models: row.fields.models.map((list) => list.map(modelOf)) } : {}),
    // TSPS plays no animation that a plugin brings along yet, so what would move stands still.
    ...(moves.has(row.fields.seqId) ? { seqId: -1 } : {}),
  } }));
  const often = (unit) => unit.ids.reduce((sum, n) => sum + (seen.get(n) ?? 0), 0);
  const useful = (unit) => (unit.row.fields.actions ?? []).some(Boolean) ? 1 : 0;
  const units = share(rows).sort((a, b) => useful(b) - useful(a) || often(b) - often(a));
  const unitTo = Numbers.allot(units.map((unit) => unit.row.id), {
    first: Math.max(Numbers.FIRST, counts.objects), last: Numbers.LAST, taken: taken("loc"),
    runs: Numbers.doorPairs(rows),
  });
  const objectTo = new Map();
  const objects = [];
  let missing = 0;
  for (const { row, ids } of units) {
    const to = unitTo.get(row.id);
    if (to === undefined) { missing += ids.length; continue; }
    objects.push({ ...row, id: to });
    for (const n of ids) objectTo.set(n, to);
  }
  if (missing) notes.push(`${missing} of its ${rows.length} objects, those seen least, are left out: this server has no numbers left for them`);

  // ---- From here on the server is changed. Definitions first: squares and spawns speak of them.
  if (items.length) {
    cache.registerCustomItems([...itemsHere, ...items]);
    const kinds = core.ItemDefinition.forId(1277)?.equipmentType?.constructor;
    for (const { id: item, baseItemId = -1, itemDef = {} } of items) {
      const props = { ...itemDef };
      if (typeof props.equipmentType === "string") props.equipmentType = kinds?.[props.equipmentType];
      if (typeof props.weaponInterface === "string") props.weaponInterface = core.WeaponInterfaces[props.weaponInterface];
      core.ItemDefinition.registerCustom(item, baseItemId, props);
    }
    fs.mkdirSync(path.dirname(memory), { recursive: true });
    fs.writeFileSync(`${memory}.tmp`, JSON.stringify({ items: { ...remembered(memory), ...Object.fromEntries(itemTo) } }));
    fs.renameSync(`${memory}.tmp`, memory);
  }
  cache.setCustomModels([...modelsHere, ...[...models].map(([n, data]) => ({ id: modelOf(n), data }))]);
  registerRows(cache, objects, `${SOURCE}-objects`);
  for (const creature of creatures) creatureOf(creature).register(api);

  let refused = 0;
  const lying = new Set();
  for (const [region, { terrain, objects: placed }] of squares) {
    if (api.replaceMapRegionData(region, terrain, Numbers.renumber(placed, objectTo, known))) lying.add(region);
    else refused++;
  }
  if (refused) notes.push(`${refused} of its ${squares.size} squares could not be laid; the lines above say why`);

  // Nobody is put on land that is not there.
  const there = new Set([...creatures.map((creature) => creature.id), ...life.copies.filter((copy) => npcTo.has(copy.id)).map((copy) => npcOf(copy.id))]);
  const ours = new Set(people);
  Life.attach(api, {
    ...life,
    copies: life.copies.filter((copy) => npcTo.has(copy.id)).map((copy) => ({ ...copy, id: npcOf(copy.id) })),
    spawns: life.spawns.filter(([n, x, y]) => lying.has(((x >> 6) << 8) | (y >> 6)) && (!ours.has(n) || there.has(npcOf(n)))).map(([n, ...rest]) => [npcOf(n), ...rest]),
    shops: life.shops.map((shop) => ({ ...shop, stock: shop.stock.map(([n, ...rest]) => [itemOf(n), ...rest]) })),
  }, SOURCE);
  Travel.attach(api, { ...world, squares: [...lying], below: [] }, api.getPluginConfig("open", true) !== false);

  if (world.below.length) notes.push("the Emberdeep under it stays shut in this version");
  if (moves.size) notes.push("objects of its own that move stand still");
  console.log(`[${SOURCE}] ${world.name} (seed ${world.seed}): ${lying.size} squares, ${objects.length} object numbers for ${rows.length - missing} objects, ${creatures.length} creatures, ${items.length} items. Go there with ::world`);
  for (const note of notes) console.log(`[${SOURCE}] ${note}.`);
}

function register(api) {
  try {
    load(api, process.cwd());
  } catch (error) {
    // The server itself is fine without the world, so it starts all the same and says what to do.
    console.error(`[${SOURCE}] the world was not loaded: ${error.message}.`);
  }
}

module.exports = {
  name: NAME,
  description: "Loads a world made in TSPS Studio beside the OSRS map.",
  config,
  register,
};
