"use strict";

/**
 * Where a world lies. The Studio writes every world on map columns 176-223, where the server can hold it but no client
 * draws it: clients stop at column 99 and row 199. Within that, columns 52-99 of rows 166-199 are empty in the game's own
 * map and hold a whole world, so that is where it goes. The place never changes, because squares saved in the map editor
 * and players who logged out there are kept by it.
 */
const EAST = -124;
const NORTH = 132;
const COLUMNS = 100;
const ROWS = 200;

const moved = (region) => {
  const x = (region >> 8) + EAST;
  const y = (region & 0xff) + NORTH;
  return x >= 0 && x < COLUMNS && y >= 0 && y < ROWS ? (x << 8) | y : -1;
};

/** The pack with its world in that place. `taken` says whether the game has a square of its own somewhere: the game keeps it. */
function settle(pack, taken) {
  if (!pack.world) return { pack, lost: 0 };
  const from = new Map();
  for (const region of pack.world.squares) {
    const to = moved(region);
    if (to < 0) throw new Error(`its square ${region} is not where the Studio puts worlds, so make the file again with a newer Studio`);
    if (!taken(to)) from.set(to, region);
  }
  const { start } = pack.world;
  const shift = ([id, x, y, ...rest]) => [id, x + EAST * 64, y + NORTH * 64, ...rest];
  return {
    lost: pack.world.squares.length - from.size,
    pack: {
      ...pack,
      world: { ...pack.world, squares: [...from.keys()], start: { ...start, x: start.x + EAST * 64, y: start.y + NORTH * 64 } },
      life: pack.life && { ...pack.life, spawns: pack.life.spawns.map(shift) },
      square: (region) => pack.square(from.get(region) ?? region),
    },
  };
}

module.exports = { settle, EAST, NORTH };
