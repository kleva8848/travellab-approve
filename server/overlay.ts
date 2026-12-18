import satori from 'satori'
import sharp from 'sharp'
import type { Zone } from './look.js'
import { blockLines, CAP, capBox, CREAM, el, FONT, GAP, GOLD, GRAPH, loadFonts, TRACK_UPPER, TYPO, typo, weightOf, type El, type SpecFont } from './typo.js'

// Текст на фото як у тесті раунду 7: по центру, поля 9%, зверху 8% / знизу 7%.
// Шрифт — лише Jost (brand/typography.json): заголовок — display (Light), надпис зверху — label (Medium капсом з розрядкою).
// Кремовий на затемненні, графітовий на світлій вуалі. Шрифти й типографіка — server/typo.ts (спільні з редактором Іри, сет 5)

// small — підпис на фото 2–10 каруселі: лише один рядок, дрібніше за заголовок обкладинки
export type PhotoText = { kicker?: string; title: string; small?: boolean }

// Прозорий PNG w×h з текстом — кладемо поверх фото (sharp composite)
// inset — додатковий відступ згори/знизу (сторіз: там лежать аватар і поле відповіді Instagram)
// opts — правки Іри: size (розмір рядка), width (поля з боків: wide — текст на всю ширину, narrow — вужчий стовпчик)
export async function textLayer(w: number, h: number, t: PhotoText, zone: Zone, frame: number, inset = 0, opts: { size?: 'bigger' | 'smaller'; width?: 'wide' | 'narrow' } = {}): Promise<Buffer> {
  const color = zone.text === 'light' ? CREAM : GRAPH
  const shadow = zone.text === 'light' ? '0 1px 3px rgba(0,0,0,0.45), 0 2px 18px rgba(0,0,0,0.45)' : 'none'
  const inner = w - 2 * frame
  // × 1.1 — колишній scale лишаємо, щоб розмір старих постів не стрибав
  const titleSize = Math.round(inner * (t.small ? 0.05 : t.title.length > 34 ? 0.058 : 0.068) * 1.1 * (opts.size === 'bigger' ? 1.2 : opts.size === 'smaller' ? 0.85 : 1))
  const side = opts.width === 'wide' ? 0.035 : opts.width === 'narrow' ? 0.18 : 0.09
  const kids: El[] = []
  if (t.kicker) {
    kids.push(el('div', {
      fontFamily: TYPO.family, fontWeight: TYPO.roles.label.weight, fontSize: Math.round(inner * 0.026), letterSpacing: `${TYPO.roles.label.track}em`, textTransform: 'uppercase',
      marginBottom: Math.round(inner * 0.022), textShadow: shadow,
    }, t.kicker))
  }
  kids.push(el('div', { fontFamily: TYPO.family, fontWeight: TYPO.roles.display.weight, fontSize: titleSize, lineHeight: 1.18, textShadow: shadow, whiteSpace: 'pre-line' }, typo(t.title)))

  const pad = zone.zone === 'top' ? { paddingTop: Math.round(frame + inset + (h - 2 * frame) * 0.08) } : { paddingBottom: Math.round(frame + inset + (h - 2 * frame) * 0.07) }
  const root = el('div', {
    width: w, height: h, display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: zone.zone === 'top' ? 'flex-start' : 'flex-end',
    paddingLeft: Math.round(frame + inner * side), paddingRight: Math.round(frame + inner * side), ...pad,
    color, textAlign: 'center',
  }, kids)

  // satori приймає React-подібні вузли (JSX не потрібен) і віддає SVG з літерами-контурами → sharp рендерить без шрифтів у системі
  const svg = await satori(root as unknown as Parameters<typeof satori>[0], { width: w, height: h, fonts: loadFonts() })
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// ───────────── Редактор Іри (сет 5): render_params.photo_spec[media_id] ─────────────
// Координати — частки фото без рамки (сторіз: без зон інтерфейсу Instagram), тож та сама спека працює в 4:5, Telegram і 9:16.
// x, y — центр блоку тексту; w — ширина блоку; size — кегль, частка ширини фото; lh — міжрядковий інтервал.
// veil: null — сила вуалі сама (від яскравості під текстом), число 0…0.85 — як поставила Іра. color: light — кремовий текст на затемненні,
// dark — графітовий на світлій вуалі. source: 'ira' — збережено Ірою, агент цей слайд ніколи не перегенеровує
// cap: 'upper' — капсом з розрядкою; 'hand' — велика рукописна перша літера (сет 6, лише заголовок, не рукописним шрифтом)
export type SpecBlock = { role: 'kicker' | 'title'; text: string; font: SpecFont; size: number; lh: number; gold: number[]; cap?: 'upper' | 'hand' | null }
export type PhotoSpec = { v: 1; x: number; y: number; w: number; veil: number | null; color: 'light' | 'dark'; blocks: SpecBlock[]; source: 'ira' | 'ai' }

// Блок → вузли satori. Слова — flex-елементи з відступом рівно в пробіл (satori не вміє інлайн-спанів для золотих слів),
// той самий layout малює DOM-прев'ю в src/components/PhotoEditor.tsx
function specBlock(b: SpecBlock, unit: number, gap: number, color: string, shadow: string): El[] {
  const f = FONT[b.font] ?? FONT.jost
  const size = Math.max(8, Math.round(b.size * unit))
  const upper = !f.script && b.cap === 'upper'
  const track = upper ? TRACK_UPPER * size : 0
  const sp = f.space * size + track
  const gold = new Set(b.gold)
  const base = { fontFamily: f.name, fontWeight: weightOf(b.font, b.role), fontSize: size, lineHeight: b.lh, letterSpacing: track, textTransform: upper ? 'uppercase' : 'none', color, textShadow: shadow }
  const cap = capOf(b)
  const word = (w: { text: string; n: number }) => {
    const st = gold.has(w.n) ? { color: GOLD } : {}
    if (!(cap && w.n === 0)) return el('div', st, w.text)
    // Перше слово з рукописною літерою: літера (свій шрифт і кегль, звисає під рядок) + решта слова
    const c = capBox(b.font, size, b.lh)
    const rest = w.text.trimStart().slice(1)
    const letter = el('div', { fontFamily: FONT[CAP.font].name, fontWeight: FONT[CAP.font].weight, fontSize: c.size, lineHeight: 1, letterSpacing: 0, textTransform: 'none', marginTop: c.mt, marginBottom: c.mb, marginRight: rest ? c.mr : 0 }, cap)
    return el('div', { ...st, display: 'flex', alignItems: 'flex-start' }, rest ? [letter, el('div', {}, rest)] : [letter])
  }
  const row = cap ? { alignItems: 'flex-start' } : {}
  return blockLines(b.text).map((groups) => groups === null
    ? el('div', { height: gap, width: 1 })
    : el('div', { ...base, ...row, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', columnGap: sp, width: '100%' },
      groups.map((g) => (g.length === 1 ? word(g[0]) : el('div', { ...row, display: 'flex', columnGap: sp }, g.map(word))))))
}

// Рукописна літера цього блоку або null: лише заголовок, не рукописним шрифтом, перша літера зі списку CAP_OK
// З 18.12.2026 рукописної літери немає (Jost скрізь) — старе cap:'hand' у збережених спеках тихо ігнорується
export const capOf = (_b: SpecBlock): string | null => null

// Прозорий PNG w×h зі спекою Іри; frame — біла рамка, inset — зони інтерфейсу згори/знизу (сторіз)
export async function specLayer(w: number, h: number, spec: PhotoSpec, frame: number, inset = 0): Promise<Buffer | null> {
  const blocks = spec.blocks.filter((b) => b.text.trim())
  if (!blocks.length) return null
  const iw = w - 2 * frame
  const ih = h - 2 * frame - 2 * inset
  const gap = Math.round(w * GAP)
  const color = spec.color === 'dark' ? GRAPH : CREAM
  const shadow = spec.color === 'dark' ? 'none' : '0 1px 3px rgba(0,0,0,0.45), 0 2px 18px rgba(0,0,0,0.45)'
  const cx = frame + spec.x * iw
  const cy = frame + inset + spec.y * ih
  const kids: El[] = []
  blocks.forEach((b, i) => {
    if (i) kids.push(el('div', { height: gap, width: 1 }))
    kids.push(...specBlock(b, iw, gap, color, shadow))
  })
  // Центр блоку — у (cx, cy): падінг з одного боку = 2·c − розмір, flex центрує в решті (як обкладинка відео, textPng centerY)
  const root = el('div', {
    width: w, height: h, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center',
    paddingTop: Math.max(0, 2 * cy - h), paddingBottom: Math.max(0, h - 2 * cy), paddingLeft: Math.max(0, 2 * cx - w), paddingRight: Math.max(0, w - 2 * cx),
  }, [el('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', width: Math.round(spec.w * iw), textAlign: 'center' }, kids)])
  const svg = await satori(root as unknown as Parameters<typeof satori>[0], { width: w, height: h, fonts: loadFonts() })
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// ───────────── Підказка «гортай →» на слайді 1 (сет «Текст на фото = продовження поста», крок В) ─────────────
// Лише якщо слайдів > 1. По центру, під блоком тексту на відстані GAP (та сама одна відстань, 16 px на 1080), Jost Light, колір і тінь як у тексту.
// У Jost Light немає символу «→» (satori його мовчки губить), тож стрілку малюємо SVG-лінією — тонкою, під вагу шрифту
export async function swipeHint(w: number, frame: number, color: 'light' | 'dark'): Promise<{ png: Buffer; w: number; h: number }> {
  const ink = color === 'dark' ? GRAPH : CREAM
  const shadow = color === 'dark' ? 'none' : '0 1px 3px rgba(0,0,0,0.45), 0 2px 18px rgba(0,0,0,0.45)'
  const size = Math.max(12, Math.round((w - 2 * frame) * 0.03))
  const aw = Math.round(size * 1.7)
  const ah = Math.round(size * 0.6)
  const sw = Math.max(1.2, size * 0.055)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${aw}" height="${ah}" viewBox="0 0 ${aw} ${ah}"><path d="M${sw} ${ah / 2}H${aw - sw}M${aw - ah * 0.5} ${sw}L${aw - sw} ${ah / 2}L${aw - ah * 0.5} ${ah - sw}" stroke="${ink}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  const arrow = { type: 'img', props: { width: aw, height: ah, src: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, style: { width: aw, height: ah, marginLeft: Math.round(size * 0.45) } } }
  const f = FONT.jost
  const W = Math.round(size * 8)
  const H = Math.round(size * 2)
  const root = el('div', { width: W, height: H, display: 'flex', alignItems: 'center', justifyContent: 'center', color: ink }, [
    el('div', { fontFamily: f.name, fontWeight: f.weight, fontSize: size, lineHeight: 1, color: ink, textShadow: shadow }, 'гортай'),
    arrow as unknown as El,
  ])
  const out = await satori(root as unknown as Parameters<typeof satori>[0], { width: W, height: H, fonts: loadFonts() })
  const { data, info } = await sharp(Buffer.from(out)).png().trim().toBuffer({ resolveWithObject: true })
  return { png: data, w: info.width, h: info.height }
}
