import sharp from 'sharp'
import { db } from './http.js'

// Сет T2 (21.12.2026): «те саме фото» = той самий кадр, навіть якщо він прийшов іншим файлом / розміром / як інший MED.
// Відбиток — dHash 256 біт: сірий 17×16, біт = «лівий піксель світліший за правий». Записується як 64 hex.
// Поріг відстані SAME = 56 / 256 калібрований на всій бібліотеці (21.12, 286 фото): однаковий кадр 0–28,
// серія з одного моменту 47 (у сітці теж читається як дубль), різні кадри ≥ 71 — між 47 і 71 порожньо.
export const SAME = 56

export async function dhash(buf: Buffer): Promise<string> {
  const W = 17
  const H = 16
  const px = await sharp(buf).rotate().greyscale().resize(W, H, { fit: 'fill' }).raw().toBuffer()
  let hex = ''
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W - 1; x += 4) {
      let n = 0
      for (let k = 0; k < 4; k++) n = (n << 1) | (px[y * W + x + k] > px[y * W + x + k + 1] ? 1 : 0)
      hex += n.toString(16)
    }
  }
  return hex
}

const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4]
export function distance(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return Number.POSITIVE_INFINITY
  let d = 0
  for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)]
  return d
}

// Без повторів: лишає перше входження кожного кадру (порядок зберігається). Для сітки підбірки — остання страховка.
export async function uniqueFrames(bufs: Buffer[]): Promise<Buffer[]> {
  const out: Buffer[] = []
  const seen: string[] = []
  for (const b of bufs) {
    const h = await dhash(b).catch(() => '')
    if (h && seen.some((s) => distance(s, h) <= SAME)) continue
    if (h) seen.push(h)
    out.push(b)
  }
  return out
}

// ───────────── Бекфіл / нові фото: media.phash + media.dup_of (SQL 031) ─────────────
// dup_of — канонічне фото групи: найстаріше (свої MED Іри раніше за знайдені агентом FND), у нього самого dup_of = null.
type Row = { media_id: string; storage_path: string | null; phash: string | null; dup_of: string | null; quality: string | null }
const BUCKET = 'post-media'
const rank = (r: Row) => [r.quality === 'agent_found' ? 1 : 0, r.media_id] as const
const older = (a: Row, b: Row) => { const x = rank(a), y = rank(b); return x[0] !== y[0] ? x[0] < y[0] : x[1].localeCompare(y[1], 'en', { numeric: true }) < 0 }

export async function hashMissing(limit = 120): Promise<{ hashed: number; dups: number; left: number; errors: string[] }> {
  const all = await db().from('media').select('media_id, storage_path, phash, dup_of, quality').not('storage_path', 'is', null).or('type.is.null,type.eq.photo').limit(20000)
  if (all.error) throw all.error
  const rows = (all.data ?? []) as Row[]
  const todo = rows.filter((r) => !r.phash).slice(0, Math.max(1, Math.min(200, limit)))
  const errors: string[] = []
  // качаємо й рахуємо по 8 паралельно — 60 с функції вистачає на ~150 фото
  for (let i = 0; i < todo.length; i += 8) {
    await Promise.all(todo.slice(i, i + 8).map(async (r) => {
      const dl = await db().storage.from(BUCKET).download(String(r.storage_path))
      // файл зник / не читається → 'err' (не 64 hex: ні з чим не збігається), щоб не смикати щоразу; повторити — SQL: update media set phash = null where phash = 'err'
      if (dl.error) { errors.push(`${r.media_id}: ${dl.error.message}`); r.phash = 'err'; return }
      try { r.phash = await dhash(Buffer.from(await dl.data.arrayBuffer())) } catch (e) { errors.push(`${r.media_id}: ${(e as Error).message}`); r.phash = 'err' }
    }))
  }
  // групи: кожне нове фото порівнюємо з усіма вже порахованими; канон — найстаріше в групі
  const hashed = rows.filter((r) => r.phash && r.phash !== 'err')
  const failed = todo.filter((r) => r.phash === 'err')
  const canon = new Map<string, Row>()
  for (const r of hashed) {
    const group = hashed.filter((o) => distance(String(o.phash), String(r.phash)) <= SAME)
    canon.set(r.media_id, group.reduce((best, o) => (older(o, best) ? o : best), r))
  }
  let dups = 0
  const changed = hashed.filter((r) => {
    const c = canon.get(r.media_id)
    const want = c && c.media_id !== r.media_id ? c.media_id : null
    if (want) dups++
    const isNew = todo.includes(r)
    if (!isNew && want === (r.dup_of ?? null)) return false
    r.dup_of = want
    return true
  })
  for (const r of [...changed, ...failed]) {
    const up = await db().from('media').update({ phash: r.phash, dup_of: r.dup_of }).eq('media_id', r.media_id)
    if (up.error) errors.push(`${r.media_id}: ${up.error.message}`)
  }
  return { hashed: todo.filter((r) => r.phash && r.phash !== 'err').length, dups, left: rows.filter((r) => !r.phash).length, errors: errors.slice(0, 10) }
}
