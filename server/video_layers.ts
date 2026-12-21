import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import satori from 'satori'
import sharp, { type OverlayOptions } from 'sharp'
import typography from '../brand/typography.json' with { type: 'json' }
import type { Plan } from './video.js'

// Фінальний рендер сторіз / рілс (сет 3): шари плану → прозорі PNG 1080×1920, які воркер кладе на clean.mp4 (ffmpeg overlay + fade).
// Layout — копія прев'ю (src/components/VideoScreen.tsx: TextBlock / Line / Watermark), константи — з src/lib/video.ts.
// Без відносних імпортів (лише `import type`): воркер запускає цей файл напряму через node (scripts/video_layers.mjs).

const VW = 1080
const VH = 1920
const SAFE_TOP = 250
const SAFE_BOTTOM = VH - 340
const GOLD = '#C9B27C'
const FADE = 0.45
const SUB_FADE = 0.12   // субтитри голосу (сет 6) — швидко, щоб встигали за мовою

const STYLES: Record<string, { font: string; size: number; gold: boolean; gap: number; track: number; upper: boolean }> = {
  hook: { font: 'playfair', size: 76, gold: false, gap: 14, track: 0, upper: false },
  title: { font: 'playfair', size: 64, gold: false, gap: 12, track: 0, upper: false },
  word: { font: 'playfair-bold', size: 108, gold: false, gap: 10, track: 0, upper: false },
  num: { font: 'playfair', size: 110, gold: true, gap: 6, track: 0, upper: false },
  sub: { font: 'montserrat', size: 46, gold: false, gap: 12, track: 0, upper: false },
  label: { font: 'montserrat', size: 38, gold: true, gap: 10, track: 5, upper: true },
}
// Шрифти — гайд Іри (brand/typography.json, 21.12.2026): заголовки Playfair Display 400 / 700, підпис і мітка Montserrat 400.
// Шрифт рядка за замовчуванням — за стилем; Іра може обрати інший з трьох (VLine.font). Старі ключі jost / cormorant / tenor / hand
// у збережених планах ігноруються — рядок малюється шрифтом свого стилю
type Face = keyof typeof typography.faces
const FONT: Record<string, { name: string; weight: number; lh: number; scale: number; script: boolean; asc: number; desc: number }> = Object.fromEntries(
  (Object.keys(typography.faces) as Face[]).map((k) => { const f = typography.faces[k]; return [k, { name: f.family, weight: f.weight, lh: typography.videoLh, scale: 1, script: false, asc: f.asc, desc: f.desc }] }),
)
// Рукописної літери немає (з 18.12.2026): CAP_OK порожній, cap:'hand' у старих планах ігнорується
const CAP = { font: 'playfair', scale: 2, drop: 0.42, kern: 0.03 }
const CAP_OK = new Set<string>()
function capBox(f: (typeof FONT)[string], size: number, lh: number) {
  const c = FONT[CAP.font]
  const cs = Math.round(size * CAP.scale)
  const mt = Math.round(((lh - f.asc - f.desc) / 2 + f.asc) * size + CAP.drop * size - ((1 - c.asc - c.desc) / 2 + c.asc) * cs)
  return { size: cs, mt, mb: Math.round(size * lh) - mt - cs, mr: Math.round(CAP.kern * size) }
}
const WM: Record<string, { w: number; h: number }> = { wm2: { w: 150, h: 150 }, wm1: { w: 330, h: 110 }, wm3: { w: 225, h: 150 } }

// Воркер запускає файл напряму (import.meta.url = server/), на Vercel — із кореня проєкту (includeFiles server/**, як overlay.ts)
const dir = (sub: string) => {
  const cwd = join(process.cwd(), 'server', sub)
  return existsSync(cwd) ? `${cwd}/` : fileURLToPath(new URL(`./${sub}/`, import.meta.url))
}

let fonts: { name: string; data: Buffer; weight: 400 | 700; style: 'normal' }[] | null = null
function loadFonts() {
  fonts ??= Object.values(typography.faces).map((f) => ({ name: f.family, data: readFileSync(`${dir('fonts')}${f.file}.ttf`), weight: f.weight as 400 | 700, style: 'normal' as const }))
  return fonts
}

// Ширина пробілу (частка кегля) з TTF: cmap формат 4 → гліф U+0020 → hmtx. Потрібна для рядків із золотими словами
function spaceEm(b: Buffer): number {
  const tables = new Map<string, number>()
  for (let i = 0; i < b.readUInt16BE(4); i++) tables.set(b.toString('latin1', 12 + 16 * i, 16 + 16 * i), b.readUInt32BE(20 + 16 * i))
  const head = tables.get('head')!, hhea = tables.get('hhea')!, hmtx = tables.get('hmtx')!, cmap = tables.get('cmap')!
  let gid = 0
  for (let i = 0; i < b.readUInt16BE(cmap + 2) && !gid; i++) {
    const st = cmap + b.readUInt32BE(cmap + 8 + 8 * i)
    if (b.readUInt16BE(cmap + 4 + 8 * i) !== 3 || b.readUInt16BE(st) !== 4) continue
    const seg = b.readUInt16BE(st + 6) / 2
    const ends = st + 14, starts = ends + 2 * seg + 2, deltas = starts + 2 * seg, ranges = deltas + 2 * seg
    for (let k = 0; k < seg; k++) {
      if (b.readUInt16BE(ends + 2 * k) < 0x20) continue
      if (b.readUInt16BE(starts + 2 * k) > 0x20) break
      const ro = b.readUInt16BE(ranges + 2 * k)
      const g = ro ? b.readUInt16BE(ranges + 2 * k + ro + 2 * (0x20 - b.readUInt16BE(starts + 2 * k))) : 0x20
      gid = (g + (ro ? 0 : b.readInt16BE(deltas + 2 * k))) & 0xffff
      break
    }
  }
  const n = b.readUInt16BE(hhea + 34)
  return b.readUInt16BE(hmtx + 4 * Math.min(gid, n - 1)) / b.readUInt16BE(head + 18)
}
let spaces: Record<string, number> | null = null
const space = (font: string) => (spaces ??= Object.fromEntries(loadFonts().map((f) => [f.name, spaceEm(f.data)])))[font] ?? 0.25

type El = { type: string; props: Record<string, unknown> }
const el = (type: string, style: Record<string, unknown>, children?: unknown): El => ({ type, props: { style, children } })

type Shot = { t0: number; t1: number }
type VText = Plan['texts'][number]
type VLine = VText['lines'][number]

// Коли текст видно — як textTimes() у src/lib/video.ts; субтитр голосу (sec) — за секундами
export function textTimes(shots: Shot[], dur: number, t: VText) {
  if (t.sec) return { t0: t.sec[0], t1: Math.min(dur, t.sec[1]) }
  const last = shots.length - 1
  const from = Math.min(t.from, last)
  const t0 = from === 0 ? 0.2 : shots[from].t0 + 0.4
  const t1 = t.to >= last ? dur : shots[t.to + 1].t0 + 0.1
  return { t0, t1 }
}

// Рядок без золота — один текстовий вузол (satori переносить слова так само, як браузер).
// Із золотими словами satori не вміє інлайн-спани → слова flex-елементами з відступом рівно в пробіл (+ розрядка);
// на початку рядка відступу немає — як браузер «з'їдає» пробіл на переносі
function line(l: VLine, gap: number): El {
  const st = STYLES[l.style] ?? STYLES.sub
  const f = FONT[l.font ?? ''] ?? FONT[st.font]
  const size = Math.round(st.size * f.scale)
  const track = f.script ? 0 : st.track
  // пробіли, але не нерозривний: обкладинка клеїть «у\u00A0воду» в одне ціле, щоб коротке слово не висіло в кінці рядка
  const words = l.text.split(/[^\S\u00A0]+/).filter(Boolean)
  const base = {
    marginTop: gap, width: Math.min(l.maxW ?? 900, 900),
    fontFamily: f.name, fontWeight: f.weight, fontSize: size, lineHeight: f.lh, letterSpacing: track,
    textTransform: !f.script && st.upper ? 'uppercase' : 'none', color: st.gold ? GOLD : '#fff',
    textShadow: '0 4px 7px rgba(0,0,0,0.75)',
  }
  const first = words[0]?.[0]?.toUpperCase()
  const cap = l.cap === 'hand' && !f.script && first && CAP_OK.has(first) ? first : null
  if (!l.gold.length && !cap) return el('div', { ...base, display: 'flex', justifyContent: 'center', textAlign: 'center' }, words.join(' '))
  // l.gold — номери окремих слів; склеєне «у\u00A0воду» — кілька слів в одному непереносному блоці
  const gold = new Set(l.gold)
  const sp = space(f.name) * size + track
  let n = -1
  const word = (w: string) => {
    const st = gold.has(++n) ? { color: GOLD } : {}
    if (!(cap && n === 0)) return el('div', st, w)
    // перше слово: рукописна літера (свій кегль, звисає під рядок, рядок не стає вищим) + решта слова
    const c = capBox(f, size, f.lh)
    const rest = w.slice(1)
    const letter = el('div', { fontFamily: FONT[CAP.font].name, fontWeight: FONT[CAP.font].weight, fontSize: c.size, lineHeight: 1, letterSpacing: 0, textTransform: 'none', marginTop: c.mt, marginBottom: c.mb, marginRight: rest ? c.mr : 0 }, cap)
    return el('div', { ...st, display: 'flex', alignItems: 'flex-start' }, rest ? [letter, el('div', {}, rest)] : [letter])
  }
  const row = cap ? { alignItems: 'flex-start' } : {}
  return el('div', { ...base, ...row, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', columnGap: sp },
    words.map((w) => (w.includes('\u00A0') ? el('div', { ...row, display: 'flex', columnGap: sp }, w.split('\u00A0').map(word)) : word(w))))
}

const lineGap = (prev: VLine | undefined, l: VLine) => (!prev ? 0 : prev.style === l.style ? 4 : (STYLES[l.style] ?? STYLES.sub).gap * 2)

// Один текст → PNG на весь кадр: смуга затемнення ±150px на всю ширину + рядки по центру (ширина 900, відступ 90)
async function textPng(t: VText, centerY?: number): Promise<Buffer> {
  const a = t.scrim
  const fade = (dirTo: 'bottom' | 'top') => el('div', {
    width: VW, height: 150,
    ...(a > 0 ? { backgroundImage: `linear-gradient(to ${dirTo}, rgba(0,0,0,0) 0%, rgba(0,0,0,${a * 0.35}) 50%, rgba(0,0,0,${a}) 100%)` } : {}),
  })
  const body = el('div', {
    display: 'flex', flexDirection: 'column', alignItems: 'center', width: VW, paddingLeft: 90, paddingRight: 90,
    ...(a > 0 ? { backgroundColor: `rgba(0,0,0,${a})` } : {}),
  }, t.lines.map((l, i) => line(l, lineGap(t.lines[i - 1], l))))
  const block = [fade('bottom'), body, fade('top')]
  // centerY (обкладинка): блок по центру на висоті centerY — нижче середини відступ зверху 2·centerY − VH, вище — знизу VH − 2·centerY;
  // flex центрує в решті кадру
  const root = centerY === undefined
    ? el('div', { display: 'flex', width: VW, height: VH, position: 'relative' }, [
      el('div', { position: 'absolute', left: 0, top: t.y - 150, display: 'flex', flexDirection: 'column', width: VW }, block),
    ])
    : el('div', {
      display: 'flex', flexDirection: 'column', justifyContent: 'center', width: VW, height: VH,
      paddingTop: Math.max(0, 2 * centerY - VH), paddingBottom: Math.max(0, VH - 2 * centerY),
    }, [
      el('div', { display: 'flex', flexDirection: 'column', width: VW }, block),
    ])
  const svg = await satori(root as unknown as Parameters<typeof satori>[0], { width: VW, height: VH, fonts: loadFonts() })
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// Знак як у прев'ю: білий (brightness(0) invert(1)) або свій золотий, drop-shadow(0 2px 4px rgba(0,0,0,.6)), opacity .88.
// at — інше місце й розмір (обкладинка «як стрічка»); без нього — як було (кут безпечної зони відео)
async function wmPng(kind: string, pos: string, color: string, at?: { x: number; y: number; w: number; h: number }): Promise<Buffer | null> {
  const box = WM[kind]
  if (!box) return null
  const { w, h } = at ?? box
  const x = at ? at.x : pos === 'br' || pos === 'tr' ? VW - 70 - w : 70
  const y = at ? at.y : pos === 'br' || pos === 'bl' ? SAFE_BOTTOM - 30 - h : SAFE_TOP + 30
  const img = await sharp(dir('watermarks') + `${kind}.png`)
    .resize(w, h, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).ensureAlpha().raw().toBuffer()
  const P = 10
  const W2 = w + 2 * P
  const H2 = h + 2 * P
  // тінь: альфа знака, зсув на 2px вниз, розмиття σ=2 (CSS blur 4px)
  const alpha = Buffer.alloc(W2 * H2)
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const yy = j + P + 2
    if (yy < H2) alpha[yy * W2 + i + P] = img[(j * w + i) * 4 + 3]
  }
  const sh = await sharp(alpha, { raw: { width: W2, height: H2, channels: 1 } }).blur(2).extractChannel(0).raw().toBuffer()  // extractChannel — інакше sharp віддає 3 канали → смуги
  const out = Buffer.alloc(W2 * H2 * 4)
  for (let j = 0; j < H2; j++) for (let i = 0; i < W2; i++) {
    const o = (j * W2 + i) * 4
    const sa = (sh[j * W2 + i] / 255) * 0.6
    const fi = i - P
    const fj = j - P
    let fa = 0
    let rgb = [0, 0, 0]
    if (fi >= 0 && fi < w && fj >= 0 && fj < h) {
      const k = (fj * w + fi) * 4
      fa = img[k + 3] / 255
      rgb = color === 'gold' ? [img[k], img[k + 1], img[k + 2]] : [255, 255, 255]
    }
    const oa = fa + sa * (1 - fa)
    if (oa <= 0) continue
    out[o] = Math.round((rgb[0] * fa) / oa)
    out[o + 1] = Math.round((rgb[1] * fa) / oa)
    out[o + 2] = Math.round((rgb[2] * fa) / oa)
    out[o + 3] = Math.round(oa * 0.88 * 255)
  }
  return sharp({ create: { width: VW, height: VH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: out, raw: { width: W2, height: H2, channels: 4 }, left: x - P, top: y - P }]).png().toBuffer()
}

export type Layer = { png: Buffer; t0: number; t1: number; fadeIn: number; fadeOut: number | null }

// План → шари з часом: fade-in з t0 за 0.45 с, fade-out до t1 (на останньому кадрі — без зникнення, як у прев'ю)
export async function videoLayers(plan: Plan, shots: Shot[], dur: number): Promise<{ texts: Layer[]; wm: Buffer | null }> {
  const texts: Layer[] = []
  for (const t of plan.texts ?? []) {
    if (!t.lines?.length) continue
    const { t0, t1 } = textTimes(shots, dur, t)
    const f = t.sec ? SUB_FADE : FADE
    texts.push({ png: await textPng(t), t0, t1, fadeIn: f, fadeOut: t1 >= dur - 0.05 ? null : Math.max(t0, t1 - f) })
  }
  const w = plan.wm ?? { kind: 'wm2', pos: 'br', color: 'white' }
  return { texts, wm: w.kind === 'off' ? null : await wmPng(w.kind, w.pos, w.color) }
}

// ───────────── Обкладинка рілса / сторіз «як стрічка» (21.12.2026, брендбук v4) ─────────────
// Чистий кадр або фото з бази 1080×1920 + надпис зверху + заголовок (*виділене* слово) + знак → JPEG. Один пресет для всіх обкладинок,
// щоб сітка профілю не була строкатою:
//  - Instagram показує рілс у сітці обрізаним до 3:4 (y 240–1680) або 4:5 (y 285–1635) → текст і знак лише всередині 4:5,
//    з відступом EDGE від краю, як текст на постах (брендбук: 8 % ширини);
//  - шрифти — гайд Іри «Quiet Luxury» (brand/typography.json, 21.12.2026): надпис зверху = roles.label (Montserrat 400 капсом з розрядкою),
//    заголовок = roles.display (Playfair Display 400), виділене *слово* — той самий Playfair золотом, як «золоте слово» в редакторі постів;
//  - колір тексту — айворі з гайду (#F3EFE5); затемнення лише під текстом, теплим чорним, без кольорових фільтрів:
//    низ ≤ 0.55, верх ≤ 0.45 (брендбук «Затемнення і фільтр») і не вище / не нижче 55 % / 45 % видимої в сітці частини;
//  - читабельність — той самий бал, що для тексту на фото постів (server/legible.ts, Сет T1). Цей файл без відносних імпортів
//    (воркер запускає його напряму), тому міряльник передають ті, хто викликає: server/video.ts і scripts/video_cover.mjs.
// y зі спеки (Іра: «Де текст») → одне з трьох місць: Вгорі / Посередині / Внизу (старі збережені y — до найближчого).
export type CoverSpec = { kicker?: string; title: string; y?: number; wm?: { kind: string; pos: string; color: string }; font?: 'cormorant' | 'tenor'; cap?: 'hand' | null }
export const COVER_Y = 1180   // «Внизу» — за замовчуванням
export const COVER_Y_MIN = 580  // «Вгорі»
export const COVER_Y_MAX = 1380
export const COVER_Y_MID = 960  // «Посередині»
export type CoverAt = 'top' | 'mid' | 'bottom'
export const coverAt = (y: number): CoverAt => (y <= 760 ? 'top' : y >= 1160 ? 'bottom' : 'mid')

const G = { top: 285, bottom: 1635 }          // 4:5 — вужча з двох обрізок сітки
const G34 = { top: 240, bottom: 1680 }        // 3:4 — частка затемнення рахується від неї (її видно найбільше)
const EDGE = 96                                // відступ тексту від краю 4:5 (≈ 8 % ширини, як пости)
const INK = typography.colors.light
const SHADE = '18,13,8'
const VEIL: Record<CoverAt, [number, number]> = { bottom: [0.42, 0.55], top: [0.34, 0.45], mid: [0.28, 0.4] } // [звичайне, максимум]
const SIZE = { kicker: 36, title: 92, titleLong: 78, long: 42, maxW: 920, gap: 22, lh: 1.12 }
const SHADOW = '0 2px 26px rgba(0,0,0,0.28)'
const WM_SIZE: Record<string, number> = { wm1: 0.34, wm2: 0.26, wm3: 0.27 } // частка ширини — як знак на фото постів (server/watermark.ts)
const WM_GAP = Math.round(VW * 0.035)

type Accent = { family: string; weight: number; style: 'normal' | 'italic'; upper: boolean; track: number; scale: number; color: string | null }
const ROLE_FACE = (r: keyof typeof typography.roles) => typography.faces[typography.roles[r].face as Face]
const ACCENT: Accent = { family: ROLE_FACE('display').family, weight: ROLE_FACE('display').weight, style: 'normal', upper: false, track: 0, scale: 1, color: GOLD }

// Міряльник читабельності (server/legible.ts legibility): готовий кадр після затемнення (raw RGB) + шар тексту → бал
export type Measure = (toned: Buffer, iw: number, ih: number, layer: Buffer, pad: number, ink: string) => Promise<{ score: number } | null>
export type CoverReport = { at: CoverAt; veil: number; score: number | null; step: number }
export type CoverOpt = { measure?: Measure; min?: number; report?: (r: CoverReport) => void }

const words = (text: string) => text.split(/\s+/).filter(Boolean)
const goldIdx = (text: string) => words(text).flatMap((w, i) => (w.startsWith('*') || w.endsWith('*') ? [i] : []))

// Заголовок словами-flex (satori не вміє інлайн-спани): виділене слово — шрифтом акценту; коротке слово («у», «на») — в одній групі з наступним
function titleEl(title: string, size: number): El {
  const D = typography.roles.display
  const DF = ROLE_FACE('display')
  const gold = new Set(goldIdx(title))
  const ws = words(title).map((w) => w.replace(/\*/g, ''))
  const gap = space(DF.family) * size
  const word = (w: string, i: number) => gold.has(i)
    ? el('div', { fontFamily: ACCENT.family, fontWeight: ACCENT.weight, fontStyle: ACCENT.style, fontSize: Math.round(size * ACCENT.scale), letterSpacing: ACCENT.track * size, textTransform: ACCENT.upper ? 'uppercase' : 'none', color: ACCENT.color ?? INK }, w)
    : el('div', {}, w)
  const groups: El[] = []
  for (let i = 0; i < ws.length; i++) {
    const g = [word(ws[i], i)]
    while (/^\p{L}{1,2}$/u.test(ws[i]) && i + 1 < ws.length) { i++; g.push(word(ws[i], i)) }
    groups.push(g.length > 1 ? el('div', { display: 'flex', alignItems: 'baseline', columnGap: gap }, g) : g[0])
  }
  return el('div', {
    display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'baseline', columnGap: gap, width: SIZE.maxW,
    fontFamily: DF.family, fontWeight: DF.weight, fontSize: size, lineHeight: SIZE.lh, letterSpacing: D.track * size,
  }, groups)
}

// Шар тексту 1080×1920 (прозорий) для місця at
async function feedText(spec: CoverSpec, at: CoverAt): Promise<Buffer | null> {
  const L = typography.roles.label
  const LF = ROLE_FACE('label')
  const kicker = spec.kicker?.trim()
  const title = spec.title?.trim()
  if (!kicker && !title) return null
  const size = title && title.replace(/\*/g, '').length > SIZE.long ? SIZE.titleLong : SIZE.title
  const kids: El[] = []
  if (kicker) kids.push(el('div', {
    display: 'flex', justifyContent: 'center', textAlign: 'center', width: SIZE.maxW, marginBottom: title ? SIZE.gap : 0,
    fontFamily: LF.family, fontWeight: LF.weight, fontSize: SIZE.kicker, lineHeight: L.lh, letterSpacing: L.track * SIZE.kicker,
    textTransform: L.upper ? 'uppercase' : 'none',
  }, kicker))
  if (title) kids.push(titleEl(title, size))
  const pad = { top: G.top + EDGE, bottom: VH - (G.bottom - EDGE) }
  const root = el('div', {
    display: 'flex', flexDirection: 'column', alignItems: 'center', width: VW, height: VH, color: INK, textShadow: SHADOW,
    justifyContent: at === 'top' ? 'flex-start' : at === 'bottom' ? 'flex-end' : 'center',
    paddingTop: at === 'top' ? pad.top : 0, paddingBottom: at === 'bottom' ? pad.bottom : 0,
  }, kids)
  const svg = await satori(root as unknown as Parameters<typeof satori>[0], { width: VW, height: VH, fonts: loadFonts() })
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// Верх і низ літер у шарі (рядки з видимою альфою, тінь не рахуємо)
async function inkRows(layer: Buffer): Promise<{ top: number; bottom: number }> {
  const a = await sharp(layer).extractChannel(3).raw().toBuffer()
  let top = -1, bottom = -1
  for (let y = 0; y < VH; y++) {
    let on = false
    for (let x = 0; x < VW; x += 2) if (a[y * VW + x] > 150) { on = true; break }
    if (on) { if (top < 0) top = y; bottom = y }
  }
  return top < 0 ? { top: VH / 2, bottom: VH / 2 } : { top, bottom }
}

// Затемнення лише під текстом: плавний градієнт від краю видимої частини до тексту; a — найтемніше місце
function veilSvg(at: CoverAt, box: { top: number; bottom: number }, a: number): Buffer {
  const lim = { bottom: G34.bottom - 0.55 * (G34.bottom - G34.top), top: G34.top + 0.45 * (G34.bottom - G34.top) }
  const st = (y: number, o: number) => `<stop offset="${Math.max(0, Math.min(1, y / VH)).toFixed(4)}" stop-color="rgb(${SHADE})" stop-opacity="${o.toFixed(3)}"/>`
  let stops: string
  if (at === 'bottom') {
    const y0 = Math.max(lim.bottom, box.top - 320)
    const y1 = Math.min(VH, box.bottom + 40)
    stops = st(y0, 0) + st(y0 + (y1 - y0) * 0.5, a * 0.6) + st(y1, a) + st(VH, a)
  } else if (at === 'top') {
    const y1 = Math.min(lim.top, box.bottom + 320)
    const y0 = Math.max(0, box.top - 40)
    stops = st(0, a) + st(y0, a) + st(y0 + (y1 - y0) * 0.5, a * 0.6) + st(y1, 0)
  } else {
    const r = 280
    stops = st(box.top - r, 0) + st(box.top - 20, a) + st(box.bottom + 20, a) + st(box.bottom + r, 0)
  }
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${VW}" height="${VH}"><defs><linearGradient id="v" x1="0" y1="0" x2="0" y2="1">${stops}</linearGradient></defs><rect width="100%" height="100%" fill="url(#v)"/></svg>`)
}

// Знак — як на постах: той самий розмір від ширини, у куті 4:5 навпроти тексту (текст унизу → знак угорі); бік — зі спеки
function wmBox(kind: string, pos: string, at: CoverAt) {
  const box = WM[kind]
  const w = Math.round(VW * (WM_SIZE[kind] ?? 0.3))
  const h = Math.round((w * box.h) / box.w)
  const right = pos !== 'bl' && pos !== 'tl'
  const top = at === 'bottom' || (at === 'top' ? false : pos === 'tr' || pos === 'tl')
  return { x: right ? VW - WM_GAP - w : WM_GAP, y: top ? G.top + WM_GAP : G.bottom - WM_GAP - h, w, h }
}

// width — прев'ю в апці (540): малюємо в повному 1080×1920 (той самий layout, що файл у чаті) і лише потім зменшуємо.
// opt.measure — перевірка читабельності: не читається → сильніше затемнення (до максимуму брендбука) → інше місце
// (лише якщо Іра не обирала місце сама) → найкращий з варіантів. Текст з обкладинки не прибираємо ніколи
export async function coverJpeg(bg: Buffer, spec: CoverSpec, width?: number, opt: CoverOpt = {}): Promise<Buffer> {
  // bg — чистий кадр 1080×1920 або фото з бази (будь-який розмір, часто горизонтальне → обрізаємо по центру до 9:16;
  // rotate() — EXIF-поворот фото з телефона, кадрам з ffmpeg нічого не робить)
  const base = await sharp(bg).rotate().resize(VW, VH, { fit: 'cover' }).removeAlpha().raw().toBuffer()
  const RAW = { raw: { width: VW, height: VH, channels: 3 as const } }
  const y = Math.max(COVER_Y_MIN, Math.min(COVER_Y_MAX, Math.round(Number(spec.y ?? COVER_Y)) || COVER_Y))
  const at0 = coverAt(y)
  const free = y === COVER_Y   // місце за замовчуванням → можна перенести; обрала сама — не чіпаємо
  const tries: { at: CoverAt; veil: number }[] = [{ at: at0, veil: VEIL[at0][0] }, { at: at0, veil: VEIL[at0][1] }]
  if (opt.measure && free) tries.push({ at: 'top', veil: VEIL.top[0] }, { at: 'top', veil: VEIL.top[1] })
  const texts = new Map<CoverAt, { png: Buffer | null; box: { top: number; bottom: number } }>()
  const textOf = async (at: CoverAt) => {
    let t = texts.get(at)
    if (!t) {
      const png = await feedText(spec, at)
      t = { png, box: png ? await inkRows(png) : { top: VH / 2, bottom: VH / 2 } }
      texts.set(at, t)
    }
    return t
  }
  let pick = { ...tries[0], score: null as number | null, step: 0 }
  if (opt.measure && (spec.kicker?.trim() || spec.title?.trim())) {
    const min = opt.min ?? 4
    // пошук — на кадрі вдвічі меншому (як Сет T1: бал майже той самий), фінал — один повний рендер
    const HW = VW / 2, HH = VH / 2
    let best: typeof pick | null = null
    for (let i = 0; i < tries.length; i++) {
      const t = tries[i]
      const { png, box } = await textOf(t.at)
      if (!png) break
      // sharp робить resize до composite — тому склеюємо в повному розмірі, потім зменшуємо
      const full = await sharp(base, RAW).composite([{ input: veilSvg(t.at, box, t.veil) }]).removeAlpha().raw().toBuffer()
      const toned = await sharp(full, RAW).resize(HW, HH).raw().toBuffer()
      const layer = await sharp(png).resize(HW, HH).png().toBuffer()
      const r = await opt.measure(toned, HW, HH, layer, 0, INK)
      const cur = { ...t, score: r?.score ?? null, step: i }
      if (!best || (cur.score ?? 0) > (best.score ?? 0)) best = cur
      if (r && r.score >= min) { best = cur; break }
    }
    if (best) pick = best
  }
  opt.report?.({ at: pick.at, veil: pick.veil, score: pick.score, step: pick.step })
  const { png, box } = await textOf(pick.at)
  const layers: OverlayOptions[] = []
  if (png) layers.push({ input: veilSvg(pick.at, box, pick.veil) }, { input: png })
  const w = spec.wm
  if (w && w.kind !== 'off' && WM[w.kind]) {
    const wm = await wmPng(w.kind, w.pos, w.color, wmBox(w.kind, w.pos, pick.at))
    if (wm) layers.push({ input: wm })
  }
  const full = sharp(base, RAW).composite(layers)
  if (!width) return full.jpeg({ quality: 92, mozjpeg: true }).toBuffer()
  // sharp робить resize до composite — тому спершу склеюємо в повному розмірі, потім окремо зменшуємо
  const { data, info } = await full.raw().toBuffer({ resolveWithObject: true })
  return sharp(data, { raw: info }).resize(width).jpeg({ quality: 82 }).toBuffer()
}
