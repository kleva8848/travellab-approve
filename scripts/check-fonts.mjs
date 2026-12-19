#!/usr/bin/env node
// Автоперевірка шрифтів (рішення Влада 18.12.2026: Jost Light — єдиний шрифт).
// Ламає збірку, якщо в коді / CSS / HTML є назва шрифту з brand/typography.json → forbidden,
// якщо у папках шрифтів є файл не Jost-*, або якщо brand/typography.json не збігається з projects/travellab-brand (коли той поруч).
// Запуск: node scripts/check-fonts.mjs  (у проєкті апки і в проєкті сайту — один і той самий файл)
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const typo = JSON.parse(readFileSync(join(root, 'brand/typography.json'), 'utf8'))
const bad = new RegExp(typo.forbidden.join('|'))  // з великої літери: назви гарнітур; ключі спек cormorant/tenor/hand — лише ідентифікатори (малюються Jost)
const SCAN = ['src', 'server', 'api', 'app', 'components', 'lib', 'n8n', 'scripts', 'public', 'index.html']
const EXT = /\.(ts|tsx|js|mjs|cjs|css|html|json|svg)$/
// n8n/src — знімки живих WF з n8n до правок (бекапи), не код апки: старі назви шрифтів у них — історія
const SKIP = /node_modules|\.next|dist|\.git|tsbuildinfo|package-lock|check-fonts\.mjs|\.bundle\.mjs|patch-jost|\/brand\/|\/n8n\/src\//
const errors = []

const walk = (p) => {
  if (!existsSync(p) || SKIP.test(p)) return
  if (statSync(p).isDirectory()) return readdirSync(p).forEach((f) => walk(join(p, f)))
  if (!EXT.test(p)) return
  readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
    const m = line.match(bad)
    if (m) errors.push(`${relative(root, p)}:${i + 1}: «${m[0]}» — шрифт поза списком (дозволений лише ${typo.family})`)
  })
}
SCAN.forEach((d) => walk(join(root, d)))

// файли шрифтів — лише Jost-*
for (const d of ['server/fonts', 'public/fonts', 'app/fonts', 'assets/fonts']) {
  const dir = join(root, d)
  if (!existsSync(dir)) continue
  for (const f of readdirSync(dir)) if (!/^Jost-(Light|Regular|Medium|SemiBold)\.(ttf|woff2)$/.test(f)) errors.push(`${d}/${f}: файл шрифту поза списком`)
}

// копія typography.json не відстала від джерела (лише якщо projects/travellab-brand поруч — локально, не на Vercel)
const src = join(root, '..', 'travellab-brand', 'typography.json')
if (existsSync(src)) {
  const h = (p) => createHash('sha1').update(readFileSync(p)).digest('hex')
  if (h(src) !== h(join(root, 'brand/typography.json'))) errors.push('brand/typography.json відрізняється від projects/travellab-brand — запусти `node sync.mjs` там')
  for (const [w, file] of Object.entries(typo.files)) {
    for (const d of ['server/fonts', 'public/fonts', 'app/fonts']) {
      for (const ext of ['ttf', 'woff2']) {
        const a = join(root, d, `${file}.${ext}`), b = join(root, '..', 'travellab-brand', 'fonts', `${file}.${ext}`)
        if (existsSync(a) && h(a) !== h(b)) errors.push(`${d}/${file}.${ext} відрізняється від brand (вага ${w})`)
      }
    }
  }
}

if (errors.length) {
  console.error('✗ Перевірка шрифтів не пройдена:\n' + errors.map((e) => '  ' + e).join('\n'))
  process.exit(1)
}
console.log(`✓ Шрифти: лише ${typo.family}, копії збігаються з джерелом`)
