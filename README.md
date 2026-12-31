# TSPS Plugin Hub

Keep this checkout beside TSPS. Source lives in one folder per public Hub ID.
Only the component folders that a plugin uses need to exist.

```text
rsps/
  tsps/
  tsps-plugins/
    plugins/
      monster-examine/
        plugin.json
        client/
        server/
      hd/
        plugin.json
        client/
      welcome-message/
        plugin.json
        server/
    dist/
```

Use Node 24, Python 3, Yarn and `npm ci`. For client work install the dependencies in
a compatible TSPS checkout. Set `TSPS_CLIENT` to its client directory if it is elsewhere.
CI pins the exact revision in [the client workflow](.github/workflows/client-plugins.yml).

```sh
yarn plugin:new                         # prompts for ID, sides, name, author and mode
yarn plugin:new frost-king both "Frost King" Sasha required
yarn plugin:build frost-king
yarn plugin:test frost-king
yarn plugin:dev frost-king
yarn plugin:catalogue                   # after changing listing metadata
yarn plugin:check                       # check manifests, source bundles and server ZIPs
```

Choose one of the two creation commands. A build writes the selected server ZIP to
`dist/<id>-<version>.zip`. A client build compiles the whole catalogue into
`dist/client/` so imports between plugins work, then loads every module. Only the
requested plugin's tests run with `plugin:test`. Client tests use a disposable copy
under `dist/test/` and may need the TSPS cache and server data. The development watcher
rebuilds on save. Refresh a running development client with `?plugin-preview`.
Reinstall the ZIP in your local server panel and restart to try server changes.
The watcher never installs server code into a running world.

Run `yarn start` from TSPS and `yarn plugin:dev <id>` from this checkout in a
second terminal. Open the local development URL with `?plugin-preview` before
login. This uses the local catalogue for required companions and local packs
for visuals without publishing or signing. The watcher tracks the selected
folder. Build each separate server dependency and install its ZIP as well.
A definitions-only plugin needs no client checkout. If a new client import is
rejected, check the TSPS release API and the Hub's `client-hub/scripts/client-api.json`
together. Only expose hooks already supported by the target client.

## Manifest

Choose a root `category` from [the submission categories](scripts/pluginCategories.json)
for server plugins. Put credits in `author`. The ZIP manifest inherits the root category.
For the default `Community` category, the packager can omit that field.
Client-only plugins can omit it and keep using client tags.

The packager checks static category declarations on the exported server plugin.
If the CommonJS export has a non-nullish `default`, the check uses that object,
as the server loader does. Use literal metadata or top-level constant aliases
so the packager can check the category and export offline settings.
Put metadata in the export object or assign it through `module.exports` or
`exports`. The check does not follow writes through a separate constant name.

```json
{
  "id": "frost-king",
  "name": "Frost King",
  "version": "1.0.0",
  "author": "Sasha",
  "description": "A frozen fortress encounter.",
  "category": "Community",
  "server": { "name": "FrostKing" },
  "client": {
    "mode": "required",
    "entry": "FrostKingPlugin",
    "configKey": "frostkingplugin",
    "tags": ["Utilities"],
    "icon": false,
    "hasConfig": false
  }
}
```

The ID matches the directory name. The server loads `server/FrostKing.plugin.js`.
The client entry is the exported class in `client/FrostKingPlugin.ts` or `.tsx`.
Include a client README. See [client conventions](client-hub/CONTRIBUTING.md).
Keep existing client directory aliases, config keys and order stable. They preserve
imports, preferences and startup order. New plugins default to their public ID and
follow the ordered plugins. Put additional Hub IDs in `server.requiredClientPlugins`.

| Client mode | Browsable | Automatically required by this server package |
| --- | --- | --- |
| standalone (client-only default) | Yes | No |
| required (paired default) | No | Yes |
| optional | No | No |

The client download catalogue retains every mode. Optional recommendations need
support from the consuming UI. Existing independent listings sharing an ID can
override client author, description and version. Required pairs share the version.

`plugin:catalogue` generates the website index in `dist/catalogue.json`, the
standalone browser list in `dist/client-catalogue.json` and the server list in
`dist/server-catalogue.json`. Commit both generated indexes. The website reads `hub.json` and server installers
read the server-only `catalogue.json`. Only distribute built ZIPs and the client
release output. The temporary `*-source` directories are build inputs.

See [migration and release checks](MIGRATION.md) before enabling publishing.

## Package layout

Each server component lives in `plugins/<id>/server/`. Its format-1 ZIP contains `plugin.json` and one CommonJS entry named `<name>.plugin.js` at the ZIP root. The manifest includes the package ID, TSPS plugin name, version and description. The entry exports the same plugin name and a `register(api)` function. The ZIP and the sum of its expanded files must each fit within 64 MiB.

### Optional cache assets

Put all assets in an optional `cache/` beside `server/` and `client/`. Declare paths
relative to that folder in the root `plugin.json`. This example needs only its
manifest and `cache/`. The Hub generates the server registration entry.

```json
{
  "id": "frost-king",
  "name": "Frost King",
  "version": "1.0.0",
  "author": "Sasha",
  "description": "Adds a frost sword.",
  "cache": {
    "items": { "sword": "items/sword.json" },
    "models": { "sword": "models/sword.dat" },
    "sprites": { "icon": "sprites/icon.png" }
  }
}
```

To build visuals locally, install the TSPS server dependencies in `../tsps`
or point `TSPS_ROOT` at your checkout. For animations, run `yarn ensure-cache`
and `yarn build` in its server directory. The Hub uses TSPS validators and
writes only server code, definitions and pack metadata into the ZIP. Visual
binaries go into a SHA-256 addressed pack in `dist/cache/`. Publishing adds it to the `cache-v1` mirror
before releasing the ZIP. Keep old packs for worlds running earlier versions.
The game fetches verified bytes from the Hub and gets runtime IDs and rewritten
sequence and graphic definitions from the world. Use `yarn plugin:dev <id>`
and `?plugin-preview` for unpublished assets on localhost. A private ZIP alone
cannot supply visuals to production clients.

Use JSON for items, NPCs and objects, DAT for models and PNG for sprites.
Animation folders contain `seq.dat` and their frame data. Graphic folders contain
`spotanim.dat` and optional `graphic.json`. Use relative paths with letters, digits,
underscores, hyphens and file extensions. The packager rejects missing files, links
and undeclared files in `cache/`.

If you provide server code, register the bundle through the server's [cache hooks](https://github.com/RSPSApp/tsps/blob/main/docs/custom-content.md#bundling-a-plugins-cache-assets).
Keep item aliases like `frost-king:sword` stable once players own them.

### Bundled JavaScript

For a plugin maintained in multiple source files, set `server.source` in the manifest to
the package-relative entry. The packager bundles those files into the same single
CommonJS entry. Keep bundled sources and data inside the plugin directory.

## Include the source of a bundled plugin

Everyone should be able to read, review and fix a plugin. If your entry is one readable
file, you are done. If a tool bundled or minified it, include the source too:

1. Put your source files in `plugins/<id>/server/`, for example in `src/`. Include local helpers and
   data, but no minified files.
2. Set `server.source` in `plugin.json` to the main file, for example `"source": "src/MyPlugin.entry.js"`.
3. Leave `<name>.plugin.js` out and the packager builds it for you. If you prefer to commit it,
   create it with the first command below. A committed entry is what ships, so CI rebuilds your
   source and checks that the code is the same. Only the comments at the top may differ.

```sh
npm ci
node scripts/check-bundles.mjs --write <id>   # build and write the entry
node scripts/check-bundles.mjs                # check every plugin, as CI does
```

An entry counts as bundled when any of these is true:

- `plugin.json` has a `source`.
- It starts with `// Generated by`, or contains the helper code that esbuild, webpack or Parcel adds.
- It has a line of 1,000 characters or more with functions in it. Long lines of plain data are fine.
- Its other lines average more than 200 characters.

The check catches the usual cases. A reviewer still reads the code.

**Can't do this yet?** Some plugins from before this rule are listed in
`scripts/bundle-exceptions.json`, each with the reason and the SHA-256 of its accepted entry.
They keep working and have time to catch up. If you fix one without its source, the check prints
the new hash: put it in the list in the same PR and describe the change. Once the source is in,
remove the plugin from the list. New plugins need their source from the start. If something
stands in the way, open the PR anyway and tell us what it is, so we can help.

The list is closed: names can be removed, but the check refuses new, renamed and returning ones,
and nothing is published while it fails. When the hash of a listed plugin changes, the check
points it out for a maintainer to look at.

**For maintainers:** the check runs from the PR's own files, so a PR can also change the check.
Review every change to `scripts/`, `.github/workflows/` and `package*.json` yourself; a green
check is not enough there.

## Publish a release

Update the version in the plugin manifest and run `yarn plugin:catalogue`, then open a
PR. The **Publish plugin releases** workflow checks that the catalogue entries can
be packaged. After the PR merges into `main`, it publishes each new version as
a GitHub Release tagged `<id>-v<version>` with the asset `<id>-<version>.zip`.
The Hub can install the plugin as soon as the release asset is available.

Use a new version for changes to a published package. The workflow skips releases
that already have their ZIP. Run the workflow manually on `main` to retry a failed
publish.

ZIPs include the plugin's static `config` declarations in `plugin.json` so the panel
can show settings before the plugin loads. Use an object in `module.exports.config`
or a reference to a top-level `const`. Values can be JSON literals or top-level
constants. Computed declarations that need to run JavaScript remain available
after startup.

For a local ZIP, run `npm ci` with Node.js 24, then `python3 scripts/package-plugin.py <id>`. To check the whole
catalogue locally, run `python3 scripts/package-plugin.py --catalogue`.

## Bundle a modular plugin

If the source is in the plugin's own folder, use `source` as described above. The script below is for listed plugins whose source is in a TSPS checkout, which also supplies the build dependencies:

```sh
node scripts/bundle-plugin.mjs /path/to/tsps <plugin-id> <entry-relative-to-tsps>
python3 scripts/package-plugin.py <plugin-id>
```

The bundler retains the TSPS license notice, checks the entry size and rejects dependencies on private TSPS engine source. Client changes still require a compatible client build.
