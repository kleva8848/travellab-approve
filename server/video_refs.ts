import { db } from './http.js'
import { isUploadPath, uploadSize, uploadUrl } from './media.js'

// Відео-референси (SQL 029, Сет 3 «Відео під текст»): Іра кидає посилання на чужий рілс або сам файл →
// воркер montage-test/video_refs.py розбирає структуру й збирає схожий рілс з її кадрів (video_drafts) або каже, чого бракує.

const HOSTS = ['instagram.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'pinterest.com', 'pin.it']
export const REF_MAX_MB = 100
export const REF_MAX_FILES = 10
const LIST_DAYS = 30
// '*' — щоб src_paths (SQL 032) підхопився, коли є, і нічого не ламалось, поки SQL не запущено
const REF_COLS = '*'

type RefRow = {
  id: string; url: string | null; src_path: string | null; src_paths?: string[] | null; note: string | null; status: string; step: string | null
  analysis: { dur?: number; summary?: string; shots?: unknown[]; result?: { verdict?: string; why?: string } } | null
  need: string | null; draft_id: string | null; error: string | null; created_at: string
}

// Посилання → нормалізоване (лише https/http і відомі сервіси) або null
export function cleanRefUrl(raw: unknown): string | null {
  const s = String(raw ?? '').trim().match(/https?:\/\/\S+/)?.[0] ?? ''
  if (!s || s.length > 500) return null
  try {
    const u = new URL(s)
    const host = u.hostname.toLowerCase()
    if (!['http:', 'https:'].includes(u.protocol) || !HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return null
    u.hash = ''
    // igsh / utm — мітки «поділитись», на відео не впливають; без них той самий рілс не дублюється
    for (const k of [...u.searchParams.keys()]) if (k === 'igsh' || k === 'igshid' || k.startsWith('utm_') || k === 'si') u.searchParams.delete(k)
    return u.toString()
  } catch {
    return null
  }
}

function view(r: RefRow) {
  const a = r.analysis ?? {}
  return {
    id: r.id, url: r.url, file: Boolean(r.src_path), files: r.src_paths?.length || (r.src_path ? 1 : 0), note: r.note, status: r.status, step: r.step, need: r.need, error: r.error,
    draft_id: r.draft_id, created_at: r.created_at,
    summary: a.summary ?? null, shots: Array.isArray(a.shots) ? a.shots.length : null, dur: a.dur ?? null,
    why: a.result?.why ?? null, verdict: a.result?.verdict ?? null,
  }
}
export type RefView = ReturnType<typeof view>

// Останні заявки (30 днів, не приховані). Без SQL 029 (нема таблиці) — порожньо, решта «Сьогодні» працює
export async function listRefs(): Promise<RefView[]> {
  const since = new Date(Date.now() - LIST_DAYS * 86400e3).toISOString()
  const r = await db().from('video_refs').select(REF_COLS)
    .eq('hidden', false).gte('created_at', since).order('created_at', { ascending: false }).limit(8)
  if (r.error) return []
  const rows = (r.data ?? []) as RefRow[]
  // рядок про відкритий фотобанк (video_drafts.auto.found, воркер video_refs.py) — лише для готових, без нових кнопок
  const ids = rows.filter((x) => x.status === 'ready' && x.draft_id).map((x) => x.draft_id as string)
  const found = new Map<string, string>()
  if (ids.length) {
    const d = await db().from('video_drafts').select('id, auto').in('id', ids)
    for (const x of (d.data ?? []) as { id: string; auto: { found?: { label?: string }[] } | null }[]) {
      const line = stockLine(x.auto?.found)
      if (line) found.set(x.id, line)
    }
  }
  return rows.map((x) => ({ ...view(x), stock: (x.draft_id && found.get(x.draft_id)) || null }))
}

// «2 кадри з відкритого фотобанку: яхта з дрона, снорклінг.» — як stock_line у video_refs.py
function stockLine(found: { label?: string }[] | undefined): string | null {
  const labels = (found ?? []).map((f) => String(f.label ?? '').trim()).filter(Boolean)
  const n = labels.length
  if (!n) return null
  const kadr = n % 10 === 1 && n !== 11 ? 'кадр' : n % 10 >= 2 && n % 10 <= 4 && !(n >= 12 && n <= 14) ? 'кадри' : 'кадрів'
  return `${n} ${kadr} з відкритого фотобанку: ${labels.join(', ')}.`
}

// Нова заявка: url або path (файл уже в Storage за підписаним посиланням) + необов'язкова примітка «про що»
export async function addRef(b: Record<string, unknown>, userId: number): Promise<{ code: number; error?: string; ref?: RefView }> {
  const note = String(b.note ?? '').trim().slice(0, 300) || null
  let row: { url?: string; src_path?: string; src_paths?: string[] }
  // path — один файл; paths — кілька (усі відео каруселі однією заявкою, SQL 032), до REF_MAX_FILES по порядку
  const paths = (Array.isArray(b.paths) ? b.paths : b.path ? [b.path] : []).map(String).slice(0, REF_MAX_FILES + 1)
  if (paths.length) {
    if (paths.length > REF_MAX_FILES) return { code: 400, error: `Не більше ${REF_MAX_FILES} файлів за раз` }
    if (paths.some((p) => !isUploadPath('ref', p, true)) || new Set(paths).size !== paths.length) return { code: 400, error: 'bad path' }
    const sizes = await Promise.all(paths.map(uploadSize))
    if (sizes.some((s) => s == null)) return { code: 400, error: 'Файл не дійшов — спробуй ще раз' }
    if (sizes.some((s) => (s ?? 0) > REF_MAX_MB * 1024 * 1024)) return { code: 400, error: `Файл більший за ${REF_MAX_MB} МБ` }
    // один файл — без src_paths (працює й до SQL 032)
    row = paths.length === 1 ? { src_path: paths[0] } : { src_path: paths[0], src_paths: paths }
  } else {
    const url = cleanRefUrl(b.url)
    if (!url) return { code: 400, error: 'Встав посилання на рілс з Instagram, TikTok або YouTube Shorts' }
    // те саме посилання вже в роботі — не дублюємо
    const same = await db().from('video_refs').select(REF_COLS)
      .eq('url', url).in('status', ['queued', 'working']).limit(1)
    if (same.error) return { code: 500, error: schemaHint(same.error.message) }
    if (same.data?.length) return { code: 200, ref: view(same.data[0] as RefRow) }
    row = { url }
  }
  const ins = await db().from('video_refs').insert({ ...row, note, created_by: userId })
    .select(REF_COLS).single()
  if (ins.error) return { code: 500, error: schemaHint(ins.error.message) }
  return { code: 200, ref: view(ins.data as RefRow) }
}

// Спробувати ще раз (після помилки або коли Іра закинула нові кадри в 00_Inbox після «бракує»)
export async function retryRef(id: string): Promise<{ code: number; error?: string }> {
  const r = await db().from('video_refs').update({ status: 'queued', step: null, error: null, attempts: 0, updated_at: new Date().toISOString() })
    .eq('id', id).in('status', ['error', 'gap', 'ready']).not('url', 'is', null).select('id')
  if (r.error) return { code: 500, error: r.error.message }
  // файл після розбору видалено — повторити можна лише посилання
  return r.data?.length ? { code: 200 } : { code: 409, error: 'Файл уже розібрано й видалено — надішли його ще раз' }
}

export async function hideRef(id: string): Promise<boolean> {
  const r = await db().from('video_refs').update({ hidden: true }).eq('id', id).select('id')
  return !r.error && Boolean(r.data?.length)
}

export const refUploadUrl = (ext: 'mov' | 'mp4') => uploadUrl('ref', ext)

function schemaHint(msg: string) {
  if (/src_paths/.test(msg)) return 'Кілька файлів одразу ще налаштовуємо (Влад запускає SQL 032) — поки надішли один файл'
  return /video_refs/.test(msg) && /does not exist|schema cache/.test(msg) ? 'Референси ще налаштовуємо (Влад запускає SQL 029)' : msg
}
