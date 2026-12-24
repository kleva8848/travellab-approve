import satori from 'satori'
import sharp, { type OverlayOptions } from 'sharp'
import { CREAM, el, GAP, loadFonts, ROLE, typo, type El } from './typo.js'
import { addWatermark, type WmKind } from './watermark.js'
import { uniqueFrames } from './phash.js'

// Сет K (19.12.2026): пост-підбірка за референсом Іри (@royal.seasons, vault Assets/ref_collection_royal_seasons_2026-12-19):
//  · обкладинка — одне фото на весь кадр, по центру велика тонка цифра (кількість пунктів), під нею тема капсом і (необов'язково) підрядок;
//  · слайд на пункт — сітка 2×2 з чотирьох фото ОДНОГО готелю / напрямку без відступів, по центру лише назва.
// Фіналу немає; знак wm1 дрібно на кожному слайді (рішення Влада 19.12). Біла рамка 30/1080 і ролі шрифтів (гайд Іри: Playfair + Montserrat) — як у решти постів,
// щоб стрічка лишалась однією системою: цифра = display Light, тема = label Medium капсом з розрядкою, назва й підрядок = sub Regular.
// Фото менше 4: 3 → одне широке зверху + два знизу, 2 → два одне над одним, 1 → на весь кадр, 0 → темний фон з назвою.
// Сет T2 (21.12): сітку НІКОЛИ не добиваємо повтором — перед розкладкою відкидаємо той самий кадр (dHash, server/phash.ts),
// навіть якщо він прийшов як інший media_id (MED-099 = MED-100). Менше унікальних → менше клітинок.

export type CollectionStyle = { font?: 'playfair' | 'playfair-bold' | 'montserrat'; size?: 'sm' | 'lg' }
export type CollectionCover = { kind: 'cover'; num: number; title: string; sub?: string | null; style?: CollectionStyle | null }
export type CollectionItem = { kind: 'item'; name: string; style?: CollectionStyle | null }
export type CollectionText = CollectionCover | CollectionItem

const W = 1080
const H = 1350
const FRAME = 30 / 1080
const SHADOW = '0 1px 3px rgba(0,0,0,0.45), 0 2px 22px rgba(0,0,0,0.5)'
const DARK = { r: 34, g: 31, b: 28 }

type Tile = { x: number; y: number; w: number; h: number }
function tiles(n: number, iw: number, ih: number): Tile[] {
  const hw = Math.floor(iw / 2)
  const hh = Math.floor(ih / 2)
  if (n >= 4) return [{ x: 0, y: 0, w: hw, h: hh }, { x: hw, y: 0, w: iw - hw, h: hh }, { x: 0, y: hh, w: hw, h: ih - hh }, { x: hw, y: hh, w: iw - hw, h: ih - hh }]
  if (n === 3) return [{ x: 0, y: 0, w: iw, h: hh }, { x: 0, y: hh, w: hw, h: ih - hh }, { x: hw, y: hh, w: iw - hw, h: ih - hh }]
  if (n === 2) return [{ x: 0, y: 0, w: iw, h: hh }, { x: 0, y: hh, w: iw, h: ih - hh }]
  if (n === 1) return [{ x: 0, y: 0, w: iw, h: ih }]
  return []
}

// М'яке затемнення до центру (еліпс): текст по центру читається на будь-якому фото, краї лишаються як є (фото не «підкручуємо»)
function centreVeil(w: number, h: number, strength: number): Buffer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><radialGradient id="g" cx="50%" cy="50%" r="55%">`
    + `<stop offset="0%" stop-color="#000" stop-opacity="${strength}"/><stop offset="60%" stop-color="#000" stop-opacity="${(strength * 0.45).toFixed(3)}"/>`
    + `<stop offset="100%" stop-color="#000" stop-opacity="0"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`
  return Buffer.from(svg)
}

// Правки Іри 23.12: шрифт головного рядка і розмір. Без вибору — як було (обкладинка: Montserrat капсом, пункт: Playfair)
const SIZE_K = { sm: 0.82, lg: 1.2 } as const
const sizeK = (s?: CollectionStyle | null) => (s?.size ? SIZE_K[s.size] ?? 1 : 1)
function mainFont(s: CollectionStyle | null | undefined, dflt: 'label' | 'display') {
  const R = ROLE
  if (!s?.font) return { f: R[dflt], upper: dflt === 'label', track: dflt === 'label' ? R.label.track : 0, lh: R[dflt].lh }
  const f = s.font === 'montserrat' ? R.label : s.font === 'playfair-bold' ? R.displayBold : R.display
  // Montserrat — капс з розрядкою (як рубрика), Playfair — звичайним регістром
  return { f, upper: s.font === 'montserrat', track: s.font === 'montserrat' ? R.label.track : 0, lh: f.lh }
}

async function textPng(t: CollectionText, inner: number): Promise<Buffer> {
  const gap = Math.round(W * GAP)
  const R = ROLE
  const kids: El[] = []
  if (t.kind === 'cover') {
    kids.push(el('div', { fontFamily: R.display.name, fontWeight: R.display.weight, fontSize: Math.round(inner * 0.34), lineHeight: 1, textShadow: SHADOW }, String(t.num)))
    kids.push(el('div', { height: gap, width: 1 }))
    const m = mainFont(t.style, 'label')
    // Playfair вужчий за капс Montserrat — той самий кегль виглядає дрібніше, тому трохи більший
    const base = m.upper ? (t.title.length > 30 ? 0.036 : 0.044) : (t.title.length > 30 ? 0.05 : 0.058)
    kids.push(el('div', {
      fontFamily: m.f.name, fontWeight: m.f.weight, fontSize: Math.round(inner * base * sizeK(t.style)), lineHeight: m.lh,
      letterSpacing: `${m.track}em`, textTransform: m.upper ? 'uppercase' : 'none', textShadow: SHADOW, whiteSpace: 'pre-line',
    }, typo(t.title)))
    if (t.sub) {
      kids.push(el('div', { height: gap, width: 1 }))
      kids.push(el('div', { fontFamily: R.sub.name, fontWeight: R.sub.weight, fontSize: Math.round(inner * 0.032), lineHeight: R.sub.lh, textShadow: SHADOW, whiteSpace: 'pre-line' }, typo(t.sub)))
    }
  } else {
    const m = mainFont(t.style, 'display')
    const base = m.upper ? (t.name.length > 26 ? 0.036 : 0.044) : (t.name.length > 26 ? 0.05 : 0.06)
    kids.push(el('div', { fontFamily: m.f.name, fontWeight: m.f.weight, fontSize: Math.round(inner * base * sizeK(t.style)), lineHeight: m.lh, letterSpacing: `${m.track}em`, textTransform: m.upper ? 'uppercase' : 'none', textShadow: SHADOW, whiteSpace: 'pre-line' }, typo(t.name)))
  }
  const side = Math.round(W * FRAME + inner * 0.1)
  const root = el('div', {
    width: W, height: H, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
    paddingLeft: side, paddingRight: side, color: CREAM, textAlign: 'center',
  }, kids)
  const svg = await satori(root as unknown as Parameters<typeof satori>[0], { width: W, height: H, fonts: loadFonts() })
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// Слайд підбірки 1080×1350: srcs — фото (обкладинка бере перше), t — текст слайда, wm — знак поста (null — без знака)
export async function collectionFrame(srcs: Buffer[], t: CollectionText, wm: WmKind | null): Promise<Buffer> {
  const pad = Math.round(W * FRAME)
  const iw = W - 2 * pad
  const ih = H - 2 * pad
  const photos = t.kind === 'cover' ? srcs.slice(0, 1) : (await uniqueFrames(srcs)).slice(0, 4)
  const layout = tiles(photos.length, iw, ih)
  const parts: OverlayOptions[] = await Promise.all(layout.map(async (r, k) => ({
    input: await sharp(photos[k]).rotate().resize(r.w, r.h, { fit: 'cover', position: sharp.strategy.attention }).removeAlpha().toColourspace('srgb').jpeg({ quality: 95 }).toBuffer(),
    left: r.x, top: r.y,
  })))
  let inner = await sharp({ create: { width: iw, height: ih, channels: 3, background: DARK } }).composite(parts).png().toBuffer()
  // затемнення до центру: на обкладинці сильніше (велика цифра), на сітці легше (лише назва)
  if (photos.length) inner = await sharp(inner).composite([{ input: centreVeil(iw, ih, t.kind === 'cover' ? 0.42 : 0.5) }]).png().toBuffer()
  let img: Buffer = await sharp(inner).extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#ffffff' }).png().toBuffer()
  img = await sharp(img).composite([{ input: await textPng(t, iw) }]).png().toBuffer()
  if (wm) img = await addWatermark(img, wm, null, pad)
  return sharp(img).jpeg({ quality: 92, mozjpeg: true }).toBuffer()
}
