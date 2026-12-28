# Studio Worlds

Puts a world made in TSPS Studio on your server, beside the OSRS map: its land, towns, people, creatures, drops and shops. The OSRS map and everything in it stay as they are. Players go there with `::world`, and `::world` brings them back to where they were.

## Install

1. **Make a world.** In TSPS Studio open **Worlds**, choose or shape one, and press **Make it for a server**. When it is ready the page shows its folder, for example `emberwake`.
2. **Copy that folder** to `server/data/worlds/` on your server, so that there is a `server/data/worlds/emberwake/world.json`.
3. **Install this plugin** from the **Plugins** panel and restart the server.
4. Look for this line in the server's log, then type `::world` in the game:

   ```
   [studio-worlds] Emberwake (seed 1): … squares, … objects, … creatures. Go there with ::world
   ```

To update a world, stop the server, replace the whole folder and start again.

## Settings

| Setting | What it does |
| --- | --- |
| World | Which folder in `server/data/worlds` to load. Leave it empty when there is only one. A server loads one world at a time, because they all lie on the same map squares. |
| Open to players | Off closes `::world`. Whoever is still in the world is taken back when they next log in. |

## Before you remove it

Turn **Open to players** off and leave the plugin on for a while, so that players who logged out in the world are taken back. If your world has items of its own, players' items hold the numbers in `server/data/saves/world-<name>-numbers.json`: keep that file, also when you update the world.

## How it gets along with the rest of your server

Everything in the game has a number. When your server, the cache editor or another plugin already uses one that the world came with, the world moves to a free one. Nothing of yours is changed.

A server has about 1,600 object numbers to give away, so pieces of scenery that nobody can click share numbers. If they still run out, the objects seen least are left out and the log says how many.

## Not in this version

- Objects of the world that move, such as swaying trees, stand still.
- The Emberdeep, the caves under the world, stays shut.
- The world map shows the OSRS map only, and ships do not sail to the world's ports.

## When it does not load

The server starts without the world and the log says why, on a line that begins with `[studio-worlds]`.

| Message | What to do |
| --- | --- |
| `no world yet` | Put the world's folder in `server/data/worlds`. |
| `is not whole` | The copy was cut short. Copy the folder again. |
| `there are 2 worlds` | Name one in the **World** setting. |
| `has format …` | Update the plugin, or make the world again with a newer Studio. |

## For developers

`src/` is the source; `StudioWorlds.plugin.js` is built from it with `node scripts/check-bundles.mjs --write studio-worlds`. `src/Creature.js` is written by the Studio (`npm run world -- loader <folder>`), so change it there. Run the tests with `node --test plugins/studio-worlds/test/*.test.cjs`.
