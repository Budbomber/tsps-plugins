#!/bin/sh
# Link.LivingPlayer.js lives in living-player/src and living-data bundles its own copy (a package may only bundle files from its own src/).
set -e
cd "$(dirname "$0")/.."
cp ../../living-player/src/Link.LivingPlayer.js ../../living-data/src/Link.LivingPlayer.js
