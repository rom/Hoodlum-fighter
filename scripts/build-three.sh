#!/bin/sh
# Rebuild web/js/vendor/three.min.js: the parts of three.js listed in
# tools/three/entry.js, tree-shaken and minified into one ES module.
# Needs Node.js and network access to the npm registry. The game itself
# needs neither: the bundle is committed.
set -eu
THREE_VERSION="${THREE_VERSION:-0.188.0}"
ESBUILD_VERSION="${ESBUILD_VERSION:-0.25.0}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp "$root/tools/three/entry.js" "$work/entry.js"
cd "$work"
npm init -y >/dev/null
npm install --silent --no-audit --no-fund "three@$THREE_VERSION" "esbuild@$ESBUILD_VERSION"
npx esbuild entry.js --bundle --minify --format=esm --target=es2020 --legal-comments=none \
  --banner:js="/* three.js r${THREE_VERSION#0.} (subset) | MIT License | Copyright 2010-2025 three.js authors | https://threejs.org */" \
  --outfile="$root/web/js/vendor/three.min.js"
cp node_modules/three/LICENSE "$root/web/js/vendor/three.LICENSE"
echo "wrote web/js/vendor/three.min.js ($(wc -c < "$root/web/js/vendor/three.min.js") bytes)"
