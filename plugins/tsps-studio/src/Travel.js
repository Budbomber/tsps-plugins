"use strict";

/** There and back. A player goes back to where they came from, or to the server's own start when that is not known. */
const BACK = "tsps-studio:back";

function attach(api, world, open) {
  const { core } = api;
  const regions = new Set([...world.squares, ...world.below]);
  const inside = (at) => regions.has(((at.getX() >> 6) << 8) | (at.getY() >> 6));
  const spot = ({ x, y, z }) => new core.Location(x, y, z);
  const home = () => core.WorldDefinition.WORLD_SPAWN.clone();
  const kept = (player) => { const at = player.getAttribute?.(BACK); return at && Number.isInteger(at.x) && !inside(spot(at)) ? spot(at) : home(); };

  api.persistAttribute(BACK, null);
  const travel = ({ player }) => {
    const here = player.getLocation();
    const there = inside(here);
    if (!there && !open) { player.sendMessage(`The way to ${world.name} is closed.`); return; }
    const to = there ? kept(player) : spot(world.start);
    if (!core.TeleportHandler.checkReqs(player, to)) return;
    if (!there) player.setAttribute(BACK, { x: here.getX(), y: here.getY(), z: here.getZ() });
    core.TeleportHandler.teleport(player, to, core.TeleportType.NORMAL, false);
  };
  for (const name of ["world", "worlds"]) api.registerCommand(name, travel, undefined, `Travel to ${world.name}, or back.`);

  // Closed: nobody is left on land that is about to go.
  if (!open) api.onPlayerLogin(({ player }) => { if (inside(player.getLocation())) player.moveTo(kept(player)); });
}

module.exports = { attach, BACK };
