#!/usr/bin/env node
// Обкладинка для воркера (montage-test/cover.py):
//   node --no-warnings scripts/video_cover.mjs <job.json> <out.jpg>
// job.json: { bg: <шлях до чистого кадру 1080×1920>, spec: {kicker, title, wm: {kind,pos,color}} }
// Той самий satori-рушій, що шари відео (server/video_layers.ts), і та сама перевірка читабельності, що на Vercel
// (server/legible.ts, Сет T1) — інакше файл від воркера відрізнявся б від прев'ю в апці
import { readFileSync, writeFileSync } from 'node:fs'
import { LEGIBLE_MIN, legibility } from '../server/legible.ts'
import { coverJpeg } from '../server/video_layers.ts'

const [jobPath, out] = process.argv.slice(2)
if (!jobPath || !out) {
  console.error('usage: node scripts/video_cover.mjs <job.json> <out.jpg>')
  process.exit(2)
}
const job = JSON.parse(readFileSync(jobPath, 'utf8'))
writeFileSync(out, await coverJpeg(readFileSync(job.bg), job.spec, undefined, { measure: legibility, min: LEGIBLE_MIN }))
console.log(`обкладинка → ${out}`)
