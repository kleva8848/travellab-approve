import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import typography from '../brand/typography.json' with { type: 'json' }

// Спільна типографіка тексту на фото поста (overlay.ts: старий textLayer і редактор Іри specLayer).
// Шрифти й рядок «слова flex-елементами» — як у server/video_layers.ts (line()). Сам video_layers.ts лишає свою копію:
// воркер на VPS запускає його напряму через node (скрипт scripts/video_layers.mjs) без відносних імпортів.
// Ті самі числа — у src/lib/photoSpec.ts (миттєве DOM-прев'ю в редакторі): змінюєш тут — міняй і там.

// Гайд Іри «Quiet Luxury» v1.0 (21.12.2026): заголовок — Playfair Display 400 (готель, емоція) або 700 (практичний гід),
// надпис зверху / пояснення — Montserrat 400. Рівно три файли, інших гарнітур і ваг немає.
// Ключі jost / cormorant / tenor / hand лишились лише для старих збережених спек — заголовок малюється Playfair 400.
export type SpecFont = 'playfair' | 'playfair-bold' | 'montserrat' | 'jost' | 'cormorant' | 'tenor' | 'hand'
// ЄДИНЕ ДЖЕРЕЛО — brand/typography.json (копія projects/travellab-brand, розкладається `node sync.mjs`).
// space — ширина пробілу (частка кегля), asc / desc — hhea з TTF (частки кегля)
export const TYPO = typography
type Face = keyof typeof typography.faces
type Role = keyof typeof typography.roles
export type FontDef = { name: string; weight: number; space: number; script: boolean; asc: number; desc: number }
const def = (k: Face): FontDef => {
  const f = typography.faces[k]
  return { name: f.family, weight: f.weight, space: f.space, script: false, asc: f.asc, desc: f.desc }
}
const faceOf = (key: string): Face => (key in typography.faces ? key : (typography.legacyFaces as Record<string, string>)[key] ?? 'playfair') as Face
export const FONT: Record<SpecFont, FontDef> = Object.fromEntries(
  [...Object.keys(typography.faces), ...Object.keys(typography.legacyFaces)].map((k) => [k, def(faceOf(k))]),
) as never
// Роль → шрифт + розрядка + капс + інтервал (для шарів, які не мають спеки: колекції, водяний знак, старий textLayer)
export const ROLE = Object.fromEntries(
  (Object.keys(typography.roles) as Role[]).map((r) => [r, { ...def(typography.roles[r].face as Face), track: typography.roles[r].track, upper: typography.roles[r].upper, lh: typography.roles[r].lh }]),
) as Record<Role, FontDef & { track: number; upper: boolean; lh: number }>
// Надпис зверху (kicker) — завжди Montserrat (роль label), хоч би що стояло в спеці; заголовок — шрифт спеки
export const fontOf = (font: SpecFont, role: 'kicker' | 'title'): FontDef => (role === 'kicker' ? ROLE.label : FONT[font] ?? FONT.playfair)
export const weightOf = (font: SpecFont, role: 'kicker' | 'title') => fontOf(font, role).weight

// ───────────── Рукописна велика літера (сет 6): cap 'hand' — перша літера заголовка обкладинки ─────────────
// Рукописної літери більше немає (з 18.12.2026): CAP / capBox лишились лише щоб не ламати імпорти.
// scale — кегль літери від кегля заголовка; drop — наскільки низ літери опускається під рядок (частка кегля заголовка);
// kern — відступ від літери до решти слова. Ті самі числа — у src/lib/photoSpec.ts (CAP)
export const CAP = { font: 'hand' as SpecFont, scale: 2, drop: 0.42, kern: 0.03 }
// Літери, які рукописом читаються першими (історія — Assets/round6/letters/README.md).
// Інша перша літера (Т Е Ґ Д Ф Х Ю Ї, цифра, лапки) — заголовок звичайний, заради літери не переписуємо
export const CAP_OK = new Set([...'АБВГЄЖЗИІЙКЛМНОПРСУЦЧШЩЯABCDHIJKLMNOPQUWYZ'])
export const capLetter = (text: string) => {
  const c = text.trimStart()[0]?.toUpperCase()
  return c && CAP_OK.has(c) ? c : null
}
// Коробка літери в рядку заголовка: базова лінія літери = базова лінія рядка + drop; від'ємний низ — щоб рядок не ставав вищим
// (одна відстань між рядками — правило Іри), літера просто звисає на наступний рядок
export function capBox(titleFont: SpecFont, size: number, lh: number) {
  const t = FONT[titleFont] ?? FONT.playfair
  const c = FONT[CAP.font]
  const cs = Math.round(size * CAP.scale)
  const mt = Math.round(((lh - t.asc - t.desc) / 2 + t.asc) * size + CAP.drop * size - ((1 - c.asc - c.desc) / 2 + c.asc) * cs)
  return { size: cs, mt, mb: Math.round(size * lh) - mt - cs, mr: Math.round(CAP.kern * size) }
}
// Палітра гайду: світлий текст — теплий айворі, темний — глибокий сіро-зелений
export const CREAM = typography.colors.light
export const GRAPH = typography.colors.dark
export const GOLD = '#C9B27C'
// Розрядка капсу (надпис «Країна · Готель») — як у старому textLayer
export const TRACK_UPPER = typography.roles.label.track
// Одна відстань між блоками / абзацами — правило Іри: 16 px на 1080 (feedback 28.10–01.11)
export const GAP = 16 / 1080

let fonts: { name: string; data: Buffer; weight: 400 | 700; style: 'normal' }[] | null = null
// Рівно три TTF з гайду; файла немає — readFileSync кидає помилку і рендер зупиняється (гайд: без підміни системним шрифтом)
export function loadFonts() {
  if (!fonts) {
    const dir = join(process.cwd(), 'server', 'fonts')
    fonts = Object.values(typography.faces).map((f) => ({
      name: f.family, data: zeroWidth(readFileSync(join(dir, `${f.file}.ttf`))), weight: f.weight as 400 | 700, style: 'normal' as const,
    }))
  }
  return fonts
}

// Невидимі символи (word joiner, ZWJ, ZWSP…) мають ширину 0.6 em → «2–   4» з діркою.
// Обнуляємо їм ширину в копії шрифту: cmap формату 4 → номер гліфа → hmtx
function zeroWidth(src: Buffer): Buffer {
  const b = Buffer.from(src)
  const tables: Record<string, number> = {}
  for (let i = 0, n = b.readUInt16BE(4); i < n; i++) tables[b.toString('latin1', 12 + i * 16, 16 + i * 16)] = b.readUInt32BE(20 + i * 16)
  const cmap = tables.cmap
  let sub = -1
  for (let i = 0, n = b.readUInt16BE(cmap + 2); i < n; i++) {
    const at = cmap + 4 + i * 8
    const o = cmap + b.readUInt32BE(at + 4)
    if (b.readUInt16BE(o) === 4 && (b.readUInt16BE(at) === 3 || b.readUInt16BE(at) === 0)) { sub = o; break }
  }
  if (sub < 0) return b
  const seg = b.readUInt16BE(sub + 6) / 2
  const end = sub + 14
  const start = end + seg * 2 + 2
  const delta = start + seg * 2
  const range = delta + seg * 2
  const glyph = (c: number) => {
    for (let i = 0; i < seg; i++) {
      if (b.readUInt16BE(end + i * 2) < c) continue
      const s = b.readUInt16BE(start + i * 2)
      if (s > c) return 0
      const ro = b.readUInt16BE(range + i * 2)
      const g = ro ? b.readUInt16BE(range + i * 2 + ro + 2 * (c - s)) : c
      return g ? (g + b.readUInt16BE(delta + i * 2)) & 0xffff : 0
    }
    return 0
  }
  const metrics = b.readUInt16BE(tables.hhea + 34)
  for (const c of [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]) {
    const g = glyph(c)
    if (g && g < metrics) b.writeUInt16BE(0, tables.hmtx + g * 4)
  }
  return b
}

export type El = { type: string; props: Record<string, unknown> }
export const el = (type: string, style: Record<string, unknown>, children?: unknown): El => ({ type, props: { style, children } })

// Типографіка старого шляху (текст агента): «2 – 4» → «2–4» (word joiner прибрано 21.12.2026: у Playfair / Montserrat його немає, малювався квадратик), короткі слова («у», «на», «та», «з»)
// не висять у кінці рядка (нерозривний пробіл); \n — ручний перенос, типографіка по кожному рядку
// Розділовий знак без пробілу перед ним (правка Іри 22.12: «Куди податись у січні ?» → знак питання сам падав на новий рядок)
const PUNCT_ONLY = /^[?!.,:;…»)]+$/u
const typo1 = (s: string) =>
  s.replace(/\s+(?=[?!.,:;…»)](?:\s|$))/gu, '').replace(/(\d)\s*([–—-])\s*(\d)/g, '$1$2$3').replace(/(^|\s)(\p{L}{1,2})\s+(?=\S)/gu, '$1$2 ').replace(/(^|\s)(\p{L}{1,2})\s+(?=\S)/gu, '$1$2 ')
export const typo = (s: string) => s.split('\n').map(typo1).join('\n')

// Рядки блоку редактора → групи слів з наскрізним номером (gold — номери слів у всьому блоці, як VLine.gold у відео).
// Коротке слово (1–2 літери) склеюється з наступним у непереносну групу — та сама типографіка, що typo(), але номери слів не з'їжджають.
// Порожній рядок (абзац) — null: відступ GAP, а не цілий порожній рядок
export type Word = { text: string; n: number }
export function blockLines(text: string): (Word[][] | null)[] {
  let n = -1
  return text.split('\n').map((line) => {
    const ws = line.split(/\s+/).filter(Boolean)
    if (!ws.length) return null
    const groups: Word[][] = []
    let cur: Word[] = []
    ws.forEach((w, i) => {
      // «?» окремим словом (пробіл перед ним) — приклеюємо до попереднього слова: інакше переноситься сам. Номер слова все одно рахуємо,
      // щоб золоті слова (gold — номери з редактора) не з'їхали
      const prev = cur.at(-1) ?? groups.at(-1)?.at(-1)
      if (PUNCT_ONLY.test(w) && prev) { prev.text += w; ++n; return }
      cur.push({ text: w, n: ++n })
      if (!(/^\p{L}{1,2}$/u.test(w) && i < ws.length - 1)) { groups.push(cur); cur = [] }
    })
    if (cur.length) groups.push(cur)
    return groups
  })
}
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length
