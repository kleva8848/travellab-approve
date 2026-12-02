#!/usr/bin/env node
// Шари відео-слайда каруселі для воркера (montage-test/carousel_worker.py):
//   node --no-warnings scripts/carousel_video_layer.mjs <job.json> <out_dir>
// job.json: { poster: "шлях/до/poster.jpg", platform: "instagram"|"telegram", params: { text, spec, edit, wm, look } }
// → <out_dir>/frame.png, veil.png, preview.jpg, geo.json { w, h, pad, iw, ih, crop }
// Node ≥ 23.6 сам знімає типи з .ts (як scripts/video_layers.mjs)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { videoSlideLayers } from '../server/render.ts'

const [jobPath, outDir] = process.argv.slice(2)
if (!jobPath || !outDir) {
  console.error('usage: node scripts/carousel_video_layer.mjs <job.json> <out_dir>')
  process.exit(2)
}
const job = JSON.parse(readFileSync(jobPath, 'utf8'))
mkdirSync(outDir, { recursive: true })
const r = await videoSlideLayers(readFileSync(job.poster), job.platform === 'telegram' ? 'telegram' : 'instagram', job.params ?? {})
writeFileSync(join(outDir, 'frame.png'), r.frame)
writeFileSync(join(outDir, 'veil.png'), r.veil)
writeFileSync(join(outDir, 'preview.jpg'), r.preview)
writeFileSync(join(outDir, 'geo.json'), JSON.stringify(r.geo))
console.log(`шари: ${r.geo.w}×${r.geo.h}, вікно ${r.geo.iw}×${r.geo.ih}, рамка ${r.geo.pad}px → ${outDir}`)
