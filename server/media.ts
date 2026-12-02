import { db } from './http.js'

export type MediaView = {
  media_id: string; url: string | null; description: string | null; width: number | null; height: number | null
  // відео-слайд (SQL 028): url — готовий нормалізований mp4 (лише proc_status = ready), poster_url — кадр для прев'ю
  type?: 'photo' | 'video'; poster_url?: string | null; proc_status?: string | null; proc_error?: string | null; dur?: number | null
}

const BUCKET = 'post-media'
const TTL_SEC = 60 * 60

// Фото для показу в апці: signed URL на 1 год (bucket приватний)
export async function mediaViews(ids: string[]): Promise<Record<string, MediaView>> {
  const unique = [...new Set(ids.filter(Boolean))]
  if (!unique.length) return {}
  const r = await db().from('media').select('media_id, storage_path, description, width, height, type, poster_path, proc_status, proc_error, dur').in('media_id', unique)
  if (r.error) throw r.error
  const rows = (r.data ?? []) as { media_id: string; storage_path: string | null; description: string | null; width: number | null; height: number | null; type: string | null; poster_path: string | null; proc_status: string | null; proc_error: string | null; dur: number | string | null }[]
  const paths = [...new Set(rows.flatMap((m) => [m.storage_path, m.poster_path]).filter(Boolean) as string[])]
  const signed = paths.length ? await db().storage.from(BUCKET).createSignedUrls(paths, TTL_SEC) : { data: [], error: null }
  if (signed.error) throw signed.error
  const byPath = new Map((signed.data ?? []).map((s) => [s.path, s.signedUrl]))
  return Object.fromEntries(
    rows.map((m) => {
      const url = m.storage_path ? byPath.get(m.storage_path) ?? null : null
      const base: MediaView = { media_id: m.media_id, url, description: m.description, width: m.width, height: m.height }
      if (m.type !== 'video') return [m.media_id, base]
      return [m.media_id, { ...base, type: 'video' as const, poster_url: m.poster_path ? byPath.get(m.poster_path) ?? null : null, proc_status: m.proc_status, proc_error: m.proc_error, dur: m.dur == null ? null : Number(m.dur) }]
    }),
  )
}

// Скільки фото готелю вже готові до показу (0 → апка пропонує додати своє)
export async function hotelPhotoCount(hotelId: string | null): Promise<number> {
  if (!hotelId) return 0
  const r = await db().from('media').select('media_id', { count: 'exact', head: true }).eq('hotel_id', hotelId).not('storage_path', 'is', null)
  return r.error ? 0 : r.count ?? 0
}

// ───────────── Своє фото (фаза 6b) ─────────────

// scope = id плану (фото до поста) або `hotel-<hotel_id>` (фото в бібліотеку готелю)
const UPLOAD_RE = (scope: string, video: boolean) => new RegExp(`^uploads/${scope}/[a-z0-9-]{8,40}\\.${video ? '(mov|mp4)' : 'jpg'}$`)

// Підписане посилання: апка вантажить файл прямо в Storage (повз ліміт тіла Vercel ~4.5 МБ)
export async function uploadUrl(scope: string, ext: 'jpg' | 'mov' | 'mp4' = 'jpg') {
  const path = `uploads/${scope}/${crypto.randomUUID()}.${ext}`
  const r = await db().storage.from(BUCKET).createSignedUploadUrl(path)
  if (r.error) throw r.error
  return { path, signed_url: r.data.signedUrl }
}

export function isUploadPath(scope: string, path: string, video = false) {
  return UPLOAD_RE(scope, video).test(path)
}

// Розмір завантаженого файлу (для перевірки ліміту відео на сервері, а не лише в апці); null — файла нема
export async function uploadSize(path: string): Promise<number | null> {
  const dir = path.slice(0, path.lastIndexOf('/'))
  const name = path.slice(path.lastIndexOf('/') + 1)
  const r = await db().storage.from(BUCKET).list(dir, { search: name, limit: 1 })
  const f = r.error ? null : (r.data ?? []).find((x) => x.name === name)
  return f ? Number((f.metadata as { size?: number } | null)?.size ?? 0) : null
}

export async function uploadExists(path: string): Promise<boolean> {
  const dir = path.slice(0, path.lastIndexOf('/'))
  const name = path.slice(path.lastIndexOf('/') + 1)
  const r = await db().storage.from(BUCKET).list(dir, { search: name, limit: 1 })
  return !r.error && (r.data ?? []).some((f) => f.name === name)
}

// Новий рядок media з номером MED-NNN — тим самим, що й бот /upload (WF-022 бере «останній» media_id за текстом)
export async function insertOwnMedia(row: { hotel_id: string | null; storage_path: string; width: number | null; height: number | null }): Promise<string> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const last = await db().from('media').select('media_id').like('media_id', 'MED-%').order('media_id', { ascending: false }).limit(1)
    if (last.error) throw last.error
    const n = Number(/(\d+)$/.exec(last.data?.[0]?.media_id ?? '')?.[1] ?? 0) + 1
    const media_id = `MED-${String(n).padStart(3, '0')}`
    const ins = await db().from('media').insert({
      media_id, hotel_id: row.hotel_id, type: 'photo', source: 'ira_personal', quality: 'ira_app',
      storage_path: row.storage_path, synced_at: new Date().toISOString(), width: row.width, height: row.height, usage_count: 0,
    })
    if (!ins.error) return media_id
    if (ins.error.code !== '23505') throw ins.error // інакше хтось щойно зайняв цей номер — пробуємо наступний
  }
  throw new Error('не вдалося видати номер фото')
}

// Своє відео Іри → рядок media (type video, proc_status queued): воркер на VPS нормалізує кліп і зробить постер (SQL 028)
export async function insertOwnVideo(row: { hotel_id: string | null; src_path: string; dur: number; width: number | null; height: number | null; mime: string; size: number }): Promise<string> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const n = await db().rpc('tl_next_media_id')
    if (n.error || typeof n.data !== 'string') throw n.error ?? new Error('не вдалося видати номер відео')
    const ins = await db().from('media').insert({
      media_id: n.data, hotel_id: row.hotel_id, type: 'video', source: 'ira_personal', quality: 'ira_app', usage_count: 0,
      src_path: row.src_path, dur: row.dur, width: row.width, height: row.height, mime: row.mime, size_bytes: row.size, proc_status: 'queued',
    })
    if (!ins.error) return n.data
    if (ins.error.code !== '23505') throw ins.error
  }
  throw new Error('не вдалося видати номер відео')
}
