# TSPS Studio

Puts what you make in TSPS Studio on your server: weapons, armour, items, creatures, bosses, objects, animations, graphics, arenas and whole worlds. It all goes beside what the server already has. The OSRS map and everything in it stay as they are.

## Install

1. **Make the file.** In TSPS Studio, open what you made, go to its last step, **Finish**, and press **Make the file**. For a world, open **Worlds** and press **Make it for a server**. You get one zip, for example `ember-blade.zip`, with everything it needs inside.
2. **Put the zip in `server/data/studio`** on your server. Make that folder if it is not there. You do not have to unpack the zip, and you can put in as many as you like.
3. **Install this plugin** from the **Plugins** panel and restart the server.
4. **Look in the server's log** for a line about each file:

   ```
   [tsps-studio] Ember blade (ember-blade.zip): 1 item.
   ```

To update something, replace its zip and restart. To take it out, delete the zip and restart.

## Using it in the game

| What | How to get at it |
| --- | --- |
| Anything | Type `::studio` as an administrator. It lists everything and the number it has on this server. |
| Weapons, armour, items | Spawn them by that number, or let a creature of yours drop or sell them. |
| Creatures and bosses | They stand where you put them in the Studio. |
| Objects | Place them by that number in the map editor. |
| Arenas | An administrator types the arena's command, which `::studio` shows, to go in and out. |
| A world | Everybody can type `::world` to go there and to come back. |

## Where a world lies

On map columns 52 to 99 of rows 166 to 199, which are empty in the game's own map. That is as far as game clients draw. Two squares at the outer edge of the sea belong to the game already, and the game keeps them.

## Changing a world in the map editor

You can change the land and the objects of a world, and what you save stays: your squares are used in place of the world's, also after you update the world.

- Log in first and press **Ctrl+E**. From the welcome screen the editor does not know the world's own objects yet.
- You can add people and creatures. The world's own do not show in the editor's list, so you cannot move or remove them there yet.

## Settings

Open the **Plugins** panel, find **TspsStudio** and open **Plugin settings**. Press **Save and restart** after a change. Everything is on to begin with. What you turn off keeps its numbers, so you can turn it on again later.

| Setting | What it does |
| --- | --- |
| Items | Weapons, armour and other items. Off: none are loaded, and nothing drops or sells them. Best while no player owns any. |
| Creatures | Creatures, bosses and people. Off: none are loaded, and nobody stands in a world. |
| Objects | Off: only the objects that a world or an arena needs are loaded. |
| Animations | Off: only the animations that something else needs are loaded. |
| Graphics | Off: only the graphics that a creature's attacks need are loaded. |
| Arenas | Off: no arenas and no commands to enter them. |
| Worlds | Off: no world is loaded. To let players leave first, turn off World open to players instead. |
| Changes to the game's own things | Off: what the Studio changed about the game's own creatures, objects and items is as it was. |
| Hair and clothes | Off: no new hair or clothes. They need a TSPS that takes them. |
| Files to leave out | Names of files in `server/data/studio` that are not loaded, with commas between them. For example: `ember-blade, cinder-king`. |
| World | Which world to load when there is more than one, by its id. A server has one world of this kind at a time, because they all lie on the same map squares. |
| World open to players | Off closes `::world`. Whoever is still in the world is taken back when they next log in. |

## Numbers

Everything in the game has a number. When something on your server already uses one that a file came with, the thing in the file gets a free one. It keeps that one from then on, also when you add more files later: `server/data/saves/studio-<name>-numbers.json` remembers it. Keep those files in your backups, because players' items and squares saved in the map editor hold these numbers.

A server has about 1,600 object numbers to give away. Pieces of a world's scenery that nobody can click share numbers. If they still run out, the objects seen least are left out and the log says how many.

## Before you remove a world

Turn **World open to players** off and leave the plugin on for a while, so that players who logged out in the world are taken back.

## Not in this version

- Boss fights, cutscenes and spells are in the files, but do not play yet. The boss itself does load, and fights with its ordinary attacks.
- New hair and body clothes need a TSPS that takes them. Without it they are left out, and the log says so.
- The Emberdeep, the caves under a world, stays shut.
- The world map shows the OSRS map only, and ships do not sail to the world's ports.

## When something does not load

The server starts without it, and the log says why on a line that begins with `[tsps-studio]`.

| Message | What to do |
| --- | --- |
| `nothing to load yet` | Put a zip from the Studio in `server/data/studio`. |
| `it is cut short` or `it is not whole` | Copy the zip again. |
| `is the same pack` | You have it twice, for example as a zip and as a folder. Delete one. |
| `there are 2 worlds` | Name one in the **World** setting. |
| `it has format …` | Update the plugin, or export it again from a newer Studio. |

## For developers

`src/` is the source; `TspsStudio.plugin.js` is built from it with `node scripts/check-bundles.mjs --write tsps-studio`. The Studio writes `src/Creature.js`, `src/Room.js` and `src/Change.js` (`npm run world -- loader <folder>`), so change those there. Run the tests with `node --test plugins/tsps-studio/test/*.test.cjs`.
