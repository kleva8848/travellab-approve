#!/bin/bash
# Збирає scripts/carousel_video_layer.bundle.mjs — один файл без залежностей від .ts і supabase-js.
# На VPS у /node_modules лише sharp і satori, а Node не вміє .js→.ts в імпортах, тож перед деплоєм воркера запускати це.
cd "$(dirname "$0")/.." || exit 1
npx esbuild scripts/carousel_video_layer.mjs --bundle --platform=node --format=esm --target=node24 \
  --external:sharp --external:satori --outfile=scripts/carousel_video_layer.bundle.mjs \
  --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" --log-level=warning
echo "→ scripts/carousel_video_layer.bundle.mjs ($(du -h scripts/carousel_video_layer.bundle.mjs | cut -f1))"
