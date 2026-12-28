"use strict";
const fs = require("fs");
const path = require("path");

/**
 * A world package: the folder that TSPS Studio's World page (or `npm run world -- make`) writes, put in
 * `server/data/worlds/<id>`. `world.json` says what is in it; it is written last, so a folder without it is not whole.
 */
const FORMAT = 1;

/** The packages there are, by id. */
function list(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, "world.json")))
    .map((entry) => entry.name).sort();
}

/** Which one to load: the one asked for, or the only one. Two worlds lie on the same squares, so there is never more than one. */
function choose(root, wanted) {
  const ids = list(root);
  if (wanted) {
    if (!ids.includes(wanted)) throw new Error(`there is no world "${wanted}" in ${root}${ids.length ? `; there is ${ids.join(", ")}` : ""}`);
    return wanted;
  }
  if (ids.length > 1) throw new Error(`there are ${ids.length} worlds in ${root} (${ids.join(", ")}); say which one in the "world" setting`);
  return ids[0] ?? null;
}

function read(root, id) {
  const folder = path.join(root, id);
  const json = (name) => JSON.parse(fs.readFileSync(path.join(folder, name), "utf8"));
  const world = json("world.json");
  if (world.format !== FORMAT) throw new Error(`"${id}" has format ${world.format} and this plugin reads ${FORMAT}: update the ${world.format > FORMAT ? "plugin" : "world"}`);
  for (const [name, { size }] of Object.entries(world.files)) {
    const file = path.resolve(folder, name);
    if (!file.startsWith(path.resolve(folder) + path.sep)) throw new Error(`"${id}" names a file outside its folder: ${name}`);
    if (!fs.existsSync(file) || fs.statSync(file).size !== size) throw new Error(`"${id}" is not whole: ${name} is missing or cut short. Copy the folder again`);
  }
  return {
    world,
    objects: json("objects.json"),
    models: json("models.json"),
    items: json("items.json"),
    animations: json("animations.json"),
    creatures: json("creatures.json"),
    life: json("life.json"),
    square: (region) => unpack(fs.readFileSync(path.join(folder, "squares", `${region}.pack`))),
  };
}

/** A map square as TSPS's map editor saves one: 28 bytes of header around the objects, then the land. */
function unpack(bytes) {
  const size = bytes.readInt32BE(20);
  const land = bytes.readInt32BE(24 + size);
  return { objects: bytes.subarray(24, 24 + size), terrain: bytes.subarray(28 + size, 28 + size + land) };
}

module.exports = { FORMAT, list, choose, read, unpack };
