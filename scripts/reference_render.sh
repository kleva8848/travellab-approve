#!/bin/bash
# Збирає і запускає scripts/reference_render.mjs (TS-імпорти сервера → esbuild). Аргумент --check — порівняти з еталоном
cd "$(dirname "$0")/.." || exit 1
T="${TMPDIR:-/tmp}/tl_ref_render.mjs"
npx esbuild scripts/reference_render.mjs --bundle --platform=node --format=esm --target=node24 --external:sharp --external:satori \
  --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" --outfile="$T" --log-level=warning || exit 1
cp "$T" scripts/_ref_tmp.mjs && node --no-warnings scripts/_ref_tmp.mjs "$@"; r=$?; rm -f scripts/_ref_tmp.mjs; exit $r
