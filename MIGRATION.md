# Unified Hub cutover

This branch imports the client repository history. The original client licence,
shared helpers, tests and packaging scripts are under `client-hub/`. The original
server packaging rules, 64 MiB limits and optional cache checks still apply.
No signing credentials belong in this repository.

## Rehearse with fresh inputs

Use separate clean checkouts of both legacy repositories. Install server Hub
dependencies with `npm ci` and use the TSPS client revision from the client workflow.
The migration command creates a new directory and refuses to overwrite it.

```sh
mkdir -p dist
node scripts/migrate.mjs ../old-server-hub ../old-client-hub dist/candidate
diff -qr plugins dist/candidate
node scripts/verify-migration.mjs ../old-server-hub ../old-client-hub ../tsps/client
```

Review differences before copying updates. Reconcile any changed shared files,
scripts, release pins, exceptions and notices separately. The verifier writes
legacy ZIPs under the old server checkout's dist directory, compares both lists,
all ZIPs, compiled modules, icons and assets and loads every new client module.
It requires matching source revisions and the same build dependencies. New shared
IDs remain independently installable until a maintainer opts into pairing.

## Upgrade existing visual plugins

Upgrade TSPS and the host installer before importing new visual ZIPs. Old installers
drop pack metadata. For plugins with inline models, sprites, animations or graphics,
move the source assets into one root `cache/`, combine declarations in the root
manifest and preserve the plugin ID and aliases. Publish a new version, verify its
pack, then replace the old install and restart before opening the world to players.
Definition-only ZIPs still work. Keep the previous world backup for rollback.

## Switch consumers separately

1. Leave pending contributions open and port them separately after cutover.
   Rerun parity checks and review workflows
   and client API changes. Preserve both Git parents when integrating this branch.
2. Deploy the website submission changes after the Hub publishes `hub.json`.
   Pause submissions during the switch so no new branches use the old layout.
   Keep the server-only root catalogue and release tags for existing installers.
3. Configure the client signing key in the destination repository under the
   existing trusted public key. Protect publishing and workflow edits. Set
   `UNIFIED_CLIENT_RELEASES=enabled` only when ready. The client job publishes
   signed releases and the browser mirror only from the destination main branch.
4. Verify a signed snapshot using the actual TSPS client before changing its
   download origin. The client and host use the old mirror on a 404 only.
   Keep the old mirror available for old clients and rollback. Never rewrite it.
5. Coordinate server releases that require new clients with client availability.
   The manifests emit Hub IDs. Exact version negotiation, historical downloads
   and optional recommendations require separate runtime changes.
