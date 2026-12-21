import sharp from 'sharp'

// Читабельність напису на фото (Сет T1, 20.12.2026). Міряємо готовий кадр (фото після вуалі) лише під літерами:
//  contrast — WCAG-контраст кольору тексту з розмитим фоном під штрихами; 10-й перцентиль = найгірші 10 % штрихів
//             (фон розмитий ≈ на товщину літери, щоб дрібний шум не рахувався фоном);
//  busy     — строкатість: середня |фото − розмите фото| у смузі навколо літер (листя, пісок, бокали);
//  score    — контраст зі знижкою за строкатість: тонкий Jost Light губиться на строкатому навіть при доброму контрасті.
// Калібрування на 50 реальних слайдах: < 3 — не читається (Zuri 2.0), ≥ 4 — читається. Поріг — LEGIBLE_MIN (варіант Б Влада).
export const LEGIBLE_MIN = Number(process.env.TL_LEGIBLE_MIN) || 4 // TL_LEGIBLE_MIN — лише для локального тесту
export type Legibility = { contrast: number; busy: number; score: number }

const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
const LUT = Float32Array.from({ length: 256 }, (_, i) => lin(i))
const relHex = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
}
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
const r2 = (v: number) => Math.round(v * 100) / 100

// toned — raw RGB iw×ih (фото без рамки, уже з вуаллю); layer — PNG w×h з текстом; pad — біла рамка; ink — колір тексту
export async function legibility(toned: Buffer, iw: number, ih: number, layer: Buffer, pad: number, ink: string): Promise<Legibility | null> {
  const raw = { raw: { width: iw, height: ih, channels: 3 as const } }
  const [grey, blur, alpha] = await Promise.all([
    sharp(toned, raw).greyscale().raw().toBuffer(),
    sharp(toned, raw).greyscale().blur(Math.max(2, iw * 0.006)).raw().toBuffer(),
    sharp(layer).ensureAlpha().extractChannel(3).extract({ left: pad, top: pad, width: iw, height: ih }).raw().toBuffer(),
  ])
  // смуга навколо літер; extractChannel(0) — sharp віддає розмиту одноканальну картинку трьома каналами
  const halo = await sharp(alpha, { raw: { width: iw, height: ih, channels: 1 } }).blur(Math.max(3, iw * 0.012)).extractChannel(0).raw().toBuffer()
  const tl = relHex(ink)
  const cs: number[] = []
  let busy = 0
  let hn = 0
  for (let i = 0; i < iw * ih; i += 2) {
    if (alpha[i] > 150) cs.push(ratio(tl, LUT[blur[i]]))
    if (halo[i] > 8) { busy += Math.abs(grey[i] - blur[i]) / 255; hn++ }
  }
  if (!cs.length) return null
  cs.sort((a, b) => a - b)
  const contrast = cs[Math.floor(cs.length * 0.1)]
  const b = hn ? busy / hn : 0
  return { contrast: r2(contrast), busy: Math.round(b * 1000) / 1000, score: r2(contrast / (1 + 9 * b)) }
}
