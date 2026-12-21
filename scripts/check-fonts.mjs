#!/usr/bin/env node
// Автоперевірка шрифтів (гайд Іри Quiet Luxury v1.0, 21.12.2026: Playfair Display 400/700 + Montserrat 400 — рівно три файли).
// Ламає збірку, якщо в коді / CSS / HTML є назва шрифту з brand/typography.json → forbidden,
// якщо у папках шрифтів є файл поза typography.json → faces, якщо SHA-256 файлу не збігається з гайдом,
// або якщо brand/typography.json не збігається з projects/travellab-brand (коли той поруч).
// Запуск: node scripts/check-fonts.mjs
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const typo = JSON.parse(readFileSync(join(root, 'brand/typography.json'), 'utf8'))
const faces = Object.values(typo.faces)
const allowed = new Set(faces.map((f) => `${f.file}.ttf`))
const bad = new RegExp(typo.forbidden.join('|'))  // з великої літери: назви гарнітур; ключі спек jost/cormorant/tenor/hand — лише ідентифікатори (малюються Playfair)
const SCAN = ['src', 'server', 'api', 'app', 'components', 'lib', 'scripts', 'public', 'index.html']
const EXT = /\.(ts|tsx|js|mjs|cjs|css|html|json|svg)$/
const SKIP = /node_modules|\.next|dist|\.git|tsbuildinfo|package-lock|check-fonts\.mjs|\.bundle\.mjs|\/brand\//
const errors = []
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

const walk = (p) => {
  if (!existsSync(p) || SKIP.test(p)) return
  if (statSync(p).isDirectory()) return readdirSync(p).forEach((f) => walk(join(p, f)))
  if (!EXT.test(p)) return
  readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
    const m = line.match(bad)
    if (m) errors.push(`${relative(root, p)}:${i + 1}: «${m[0]}» — шрифт поза гайдом (дозволені лише Playfair Display і Montserrat)`)
  })
}
SCAN.forEach((d) => walk(join(root, d)))

// файли шрифтів — лише три з гайду, байт у байт
for (const d of ['server/fonts', 'public/fonts']) {
  const dir = join(root, d)
  if (!existsSync(dir)) continue
  for (const f of readdirSync(dir)) {
    if (/_OFL\.txt$/.test(f)) continue
    if (!allowed.has(f)) { errors.push(`${d}/${f}: файл шрифту поза гайдом`); continue }
    const face = faces.find((x) => `${x.file}.ttf` === f)
    if (sha(join(dir, f)) !== face.sha256) errors.push(`${d}/${f}: SHA-256 не збігається з гайдом — файл підмінено`)
  }
  for (const f of allowed) if (!existsSync(join(dir, f))) errors.push(`${d}/${f}: файлу немає (рендер без нього заборонено)`)
}

// копія typography.json не відстала від джерела (лише якщо projects/travellab-brand поруч — локально, не на Vercel)
const src = join(root, '..', 'travellab-brand', 'typography.json')
if (existsSync(src) && sha(src) !== sha(join(root, 'brand/typography.json'))) errors.push('brand/typography.json відрізняється від projects/travellab-brand — запусти `node sync.mjs` там')

if (errors.length) {
  console.error('✗ Перевірка шрифтів не пройдена:\n' + errors.map((e) => '  ' + e).join('\n'))
  process.exit(1)
}
console.log('✓ Шрифти: Playfair Display 400/700 + Montserrat 400 (гайд Іри), копії збігаються з джерелом')
