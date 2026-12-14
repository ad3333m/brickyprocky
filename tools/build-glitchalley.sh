#!/usr/bin/env sh
# Builds the standalone Glitch Alley site (glitchalley.pages.dev) from docs/:
# the arcade page becomes the root index.html, next to the files it uses.
# Usage: sh tools/build-glitchalley.sh
#        cd .cache && npx wrangler pages deploy glitchalley --project-name glitchalley --branch main
#        (run it from .cache: from the repo root wrangler would bundle functions/, the BrickyProcky lock)
set -e
cd "$(dirname "$0")/.."
OUT=.cache/glitchalley
rm -rf "$OUT"
mkdir -p "$OUT/games" "$OUT/assets"
cp docs/arcade/index.html docs/play.html docs/sw.js "$OUT/"
cp -r docs/scram docs/baremux docs/epoxy docs/libcurl "$OUT/"
cp -r docs/games/catalog.json docs/games/pix docs/games/html "$OUT/games/"
cp -r docs/assets/adshield.js docs/assets/apps "$OUT/assets/"
cp .cache/glitchalley-sites.html "$OUT/sites-copy.html" 2>/dev/null || true
printf "/sites-copy.html\n  Access-Control-Allow-Origin: *\n" > "$OUT/_headers"
printf "/games/*\n  Access-Control-Allow-Origin: *\n" >> "$OUT/_headers" # the Google Sites copy fetches the catalog cross-origin
echo "built $OUT"
