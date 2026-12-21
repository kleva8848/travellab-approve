#!/usr/bin/env node
// Еталонний рендер шрифтів (сет F, 18.12.2026): пост (classic і спека Іри), обкладинка рілс, водяний знак → reference/*.jpg + MANIFEST.json.
//   bash scripts/reference_render.sh          — перерахувати еталон
//   bash scripts/reference_render.sh --check  — порівняти з MANIFEST.json (падає, якщо вигляд змінився — перевір при деплої)
// Фон — фіксований градієнт, текст — з українськими і ї є ґ ʼ № та цифрами, щоб ловити підміну гліфів.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { textLayer } from '../server/overlay.ts'
import { specLayer } from '../server/overlay.ts'
import { coverJpeg } from '../server/video_layers.ts'

const check = process.argv.includes('--check')
const out = 'reference'
mkdirSync(out, { recursive: true })
const bg = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#5d7a86' } })
  .composite([{ input: Buffer.from(`<svg width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9ec3d0"/><stop offset="1" stop-color="#2f4b57"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`) }])
  .png().toBuffer()
const TEXT = 'Острів, де час повільніший: №5, ґанок, їдальня, є сад, п’ять зірок 2–4 ночі'
const files = {}

const W = 1080, H = 1350
const base = await bg(W, H)
const classic = await textLayer(W, H, { kicker: 'Мальдіви · Готель', title: TEXT }, { zone: 'bottom', text: 'light', source: 'hint' }, 0)
files['post_classic.jpg'] = await sharp(base).composite([{ input: classic }]).jpeg({ quality: 90 }).toBuffer()

const spec = {
  v: 1, x: 0.5, y: 0.5, w: 0.84, veil: null, color: 'light', source: 'ira',
  blocks: [
    { role: 'kicker', text: 'Сейшельські острови', font: 'montserrat', size: 0.035, lh: 1.25, gold: [], cap: 'upper' },
    { role: 'title', text: 'Four Seasons\nResort Seychelles', font: 'playfair', size: 0.092, lh: 1.12, gold: [], cap: null },
  ],
}
const specPng = await specLayer(W, H, spec, 0)
files['post_spec.jpg'] = await sharp(base).composite([{ input: specPng }]).jpeg({ quality: 90 }).toBuffer()

// гайд Іри: GUIDE — Playfair Bold; ще й усі українські літери ҐЄІЇЙ та апостроф
const guide = { ...spec, blocks: [{ ...spec.blocks[0], text: 'Практичний гід' }, { ...spec.blocks[1], text: 'Сафарі: ґанок, її, Йорданія, м’ята', font: 'playfair-bold', size: 0.1 }] }
files['post_guide.jpg'] = await sharp(base).composite([{ input: await specLayer(W, H, guide, 0) }]).jpeg({ quality: 90 }).toBuffer()

// старі спеки з ключами jost / cormorant / tenor / hand: заголовок — Playfair 400, надпис зверху — Montserrat
const legacy = { ...spec, blocks: spec.blocks.map((b, i) => ({ ...b, font: ['tenor', 'cormorant'][i], cap: i ? 'hand' : 'upper' })) }
files['post_legacy_keys.jpg'] = await sharp(base).composite([{ input: await specLayer(W, H, legacy, 0) }]).jpeg({ quality: 90 }).toBuffer()

files['cover_reel.jpg'] = await coverJpeg(await bg(1080, 1920), { kicker: 'Мальдіви · Готель', title: 'Острів, де *час* повільніший №5 ґанок їдальня' })

const manifest = {}
for (const [name, buf] of Object.entries(files)) manifest[name] = createHash('sha1').update(await sharp(buf).raw().toBuffer()).digest('hex')
if (check) {
  const ref = JSON.parse(readFileSync(`${out}/MANIFEST.json`, 'utf8'))
  const diff = Object.keys(manifest).filter((k) => ref[k] !== manifest[k])
  if (diff.length) {
    for (const k of diff) writeFileSync(`${out}/_now_${k}`, files[k])
    console.error(`✗ Еталон змінився: ${diff.join(', ')} (поточні — reference/_now_*)`)
    process.exit(1)
  }
  console.log('✓ Еталонний рендер збігається')
} else {
  for (const [name, buf] of Object.entries(files)) writeFileSync(`${out}/${name}`, buf)
  writeFileSync(`${out}/MANIFEST.json`, JSON.stringify(manifest, null, 2) + '\n')
  console.log('→ reference/', Object.keys(files).join(', '))
}
