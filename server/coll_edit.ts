import { randomUUID } from 'node:crypto'
import { db } from './http.js'
import { insertOwnMedia } from './media.js'
import { notifyN8n } from './review.js'
import { hashMissing } from './phash.js'
import { wmDefaultOn } from './render.js'
import {
  asCollection, CELLS, COLL_FONTS, COLL_TEXT_MAX, collKey, collMediaIds, countryOf, hotelFor, normalize, placeInto, poolFor, siblingsFor, srcUrl, T2, T2_ACTIVE, usedKeys,
  type CollFont, type CollParams, type CollSize, type CollStyle, type HotelRow, type MediaRow, type PlanUse,
} from './coll_model.js'

// Правки Іри 22.12 до підбірки: фото в кожній клітинці сітки 2×2 міняються прямо в апці.
//  swap        — «Інша фотка» в клітинці: спершу з того, що вже є (свої фото готелю, знайдені раніше), нема → агент WF-070 шукає нові (у фоні)
//  own         — «+ Свої фото» в клітинку / на порожній слайд
//  remove_cell — прибрати одне фото з сітки (сітка стає 3 / 2 / 1)
//  remove_item — прибрати пункт з підбірки (✕ на слайді); цифра на обкладинці — теж, якщо збігалась з кількістю пунктів
//  text        — (23.12) текст слайда і шрифт/розмір: обкладинка — тема й підрядок, пункт — підпис (label; name лишається ключем)
//  wm          — знак на цьому слайді є / нема (ключ слайда, а не media_id: фото в сітці міняються)
// Кожна правка — одна нова версія (той самий текст, статус не змінюється, як add_photo). Пошук агентом — без нової версії,
// мітка search у пункті; коли WF-072 відповість (coll_found), знайдені фото стають у ту клітинку новою версією.

export type CollOp =
  | { op: 'swap'; slide: number; cell: number | null }
  | { op: 'own'; slide: number; cell: number | null; items: { path: string; width: number | null; height: number | null }[] }
  | { op: 'remove_cell'; slide: number; cell: number }
  | { op: 'remove_item'; slide: number }
  | { op: 'wm'; slide: number; on: boolean }
  | { op: 'text'; slide: number; text?: string; sub?: string; font?: CollFont | null; size?: CollSize | null }
export type CollResult =
  | { ok: true; done: 'swapped' | 'added' | 'removed' | 'searching' | 'none' | 'wm' | 'text'; message: string }
  | { ok: false; conflict?: true; error?: string }

const BUSY = ['regenerating', 'generating']
type State = {
  planId: string; platform: string; status: string; versionNo: number; versionId: string
  rp: Record<string, unknown>; c: CollParams; wm: Record<string, boolean>; media: MediaRow[]; byId: Map<string, MediaRow>; hotels: HotelRow[]
}

async function load(planId: string): Promise<State | null> {
  const p = await db().from('content_plan').select('platform, review_status, version_no, current_version_id, published_at').eq('id', planId).maybeSingle()
  if (p.error) throw p.error
  if (!p.data?.current_version_id || p.data.published_at || BUSY.includes(String(p.data.review_status))) return null
  const [v, m, h] = await Promise.all([
    db().from('post_versions').select('id, render_params, media_ids').eq('id', p.data.current_version_id).maybeSingle(),
    // select * — і до SQL 031 (без dup_of) не падає; фото небагато (сотні), як у WF-069
    db().from('media').select('*').not('storage_path', 'is', null).limit(10000),
    db().from('hotels').select('hotel_id, name, country, city, website, status'),
  ])
  if (v.error) throw v.error
  if (m.error) throw m.error
  if (h.error) throw h.error
  const rp = (v.data?.render_params as Record<string, unknown> | null) ?? {}
  const raw = asCollection(rp.collection)
  if (!raw || !v.data) return null
  const media = (m.data ?? []) as MediaRow[]
  const byId = new Map(media.map((x) => [x.media_id, x]))
  return {
    planId, platform: String(p.data.platform), status: String(p.data.review_status), versionNo: Number(p.data.version_no), versionId: String(v.data.id),
    rp, c: normalize(raw, media), wm: wmByslide(rp, raw, (v.data.media_ids as string[] | null) ?? []), media, byId, hotels: (h.data ?? []) as HotelRow[],
  }
}

// Знак по слайдах до 22.12 зберігався за media_ids[i] (і для підбірки з порожнім пунктом не збігався зі слайдом). Першою ж правкою
// переносимо в ключі слайдів (coll:…) і прибираємо старі — щоб старий ключ ніколи не «сплив» на іншому слайді після зсуву media_ids
function wmByslide(rp: Record<string, unknown>, c: CollParams, mediaIds: string[]): Record<string, boolean> {
  const old = (rp.wm_slides as Record<string, boolean> | undefined) ?? {}
  const out: Record<string, boolean> = {}
  for (let i = 0; i <= c.slides.length; i++) {
    const key = collKey(c, i)
    const legacy = mediaIds[i]
    if (typeof old[key] === 'boolean') out[key] = old[key]
    else if (legacy && typeof old[legacy] === 'boolean') out[key] = old[legacy]
  }
  return out
}

const keyOf = (s: State) => (id: string) => s.byId.get(id)?.dup_of || id
const collKeys = (s: State, c: CollParams = s.c) => new Set([c.cover.media_id, ...c.slides.flatMap((x) => x.media_ids)].filter((x): x is string => Boolean(x)).map(keyOf(s)))

async function usedElsewhere(s: State): Promise<Set<string>> {
  const since = new Date(Date.now() - T2.LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10)
  const r = await db().from('content_plan')
    .select('id, platform, review_status, scheduled_for, published_at, ver:post_versions!content_plan_current_version_fk(media_ids, render_params)')
    .not('current_version_id', 'is', null).or(`review_status.in.(${T2_ACTIVE.join(',')}),published_at.gte.${since}`).limit(5000)
  if (r.error) throw r.error
  return usedKeys((r.data ?? []) as unknown as PlanUse[], keyOf(s), { plan_id: s.planId, platform: s.platform })
}

// Нова версія з цією підбіркою; expected = null — відповідь агента у фоні (Іра могла щось змінити — беремо поточну версію)
async function save(s: State, c: CollParams, expected: number | null, trigger: 'photo_edit' | 'own_photo', extra: Record<string, unknown> = {}): Promise<boolean> {
  const r = await db().rpc('tl_add_version', {
    p_content_plan_id: s.planId, p_text: null, p_trigger: trigger, p_expected_version_no: expected,
    p_media_ids: collMediaIds(c), p_render_params: { ...s.rp, wm_slides: s.wm, ...extra, collection: c }, p_prompt_version: 'coll-edit', p_review_status: s.status,
  })
  if (r.error) {
    if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return false
    throw r.error
  }
  return true
}

// Мітка пошуку / примітка агента — у поточній версії без нової (як saveStory): не плодимо версії «шукаю…»
async function patchInPlace(s: State, k: number, patch: Partial<CollParams['slides'][number]>) {
  const cur = asCollection(s.rp.collection)
  if (!cur?.slides[k]) return
  const slides = cur.slides.map((x, i) => (i === k ? { ...x, ...patch } : x))
  const r = await db().from('post_versions').update({ render_params: { ...s.rp, collection: { ...cur, slides } } }).eq('id', s.versionId)
  if (r.error) throw r.error
}

const withItem = (c: CollParams, k: number, patch: Partial<CollParams['slides'][number]>): CollParams =>
  ({ ...c, slides: c.slides.map((x, i) => (i === k ? { ...x, ...patch } : x)) })
const addSkip = (skip: string[] | undefined, out: string[]) => [...new Set([...(skip ?? []), ...out])].slice(-60)

export async function editCollection(planId: string, expected: number, op: CollOp): Promise<CollResult> {
  const s = await load(planId)
  if (!s || s.versionNo !== expected) return { ok: false, conflict: true }
  const n = s.c.slides.length
  if (!Number.isInteger(op.slide) || op.slide < 0 || op.slide > n) return { ok: false, error: 'немає такого слайда' }
  const k = op.slide - 1 // пункт; -1 = обкладинка
  const item = k >= 0 ? s.c.slides[k] : null

  if (op.op === 'wm') {
    const key = collKey(s.c, op.slide)
    const wm = { ...s.wm }
    if (op.on === wmDefaultOn(op.slide === 0)) delete wm[key]
    else wm[key] = op.on
    return (await save(s, s.c, expected, 'photo_edit', { wm_slides: wm }))
      ? { ok: true, done: 'wm', message: op.on ? `Знак на слайді ${op.slide + 1} поставила` : `Знак зі слайда ${op.slide + 1} прибрала` }
      : { ok: false, conflict: true }
  }

  if (op.op === 'text') {
    const clean = (x: string) => x.replace(/\s+/g, ' ').trim().slice(0, COLL_TEXT_MAX)
    const prev: CollStyle = (item ? item.style : s.c.cover.style) ?? {}
    const style: CollStyle = { ...prev }
    if (op.font !== undefined) { if (op.font && COLL_FONTS.includes(op.font)) style.font = op.font; else delete style.font }
    if (op.size !== undefined) { if (op.size === 'sm' || op.size === 'lg') style.size = op.size; else delete style.size }
    const st = Object.keys(style).length ? style : null
    let c: CollParams
    if (!item) {
      const title = op.text === undefined ? s.c.cover.title : clean(op.text)
      if (!title) return { ok: false, error: 'тема на обкладинці не може бути порожньою' }
      const sub = op.sub === undefined ? s.c.cover.sub : clean(op.sub) || null
      c = { ...s.c, cover: { ...s.c.cover, title, sub, style: st } }
    } else {
      const label = op.text === undefined ? item.label : clean(op.text)
      if (op.text !== undefined && !label) return { ok: false, error: 'підпис не може бути порожнім' }
      c = withItem(s.c, k, { label: label && label !== item.name ? label : null, style: st })
    }
    return (await save(s, c, expected, 'photo_edit'))
      ? { ok: true, done: 'text', message: op.text !== undefined || op.sub !== undefined ? 'Текст на слайді змінила' : 'Шрифт на слайді змінила' }
      : { ok: false, conflict: true }
  }

  if (op.op === 'remove_item') {
    if (!item) return { ok: false, error: 'обкладинку не прибрати' }
    if (n <= 1) return { ok: false, error: 'це останній пункт підбірки' }
    const num = Number(s.c.cover.num) === n ? n - 1 : s.c.cover.num
    const c: CollParams = { ...s.c, cover: { ...s.c.cover, num }, slides: s.c.slides.filter((_, i) => i !== k) }
    const wm = { ...s.wm }
    delete wm[collKey(s.c, op.slide)]
    return (await save(s, c, expected, 'photo_edit', { wm_slides: wm }))
      ? { ok: true, done: 'removed', message: `«${item.name}» прибрала з підбірки. Текст поста — перевір, чи там його теж треба прибрати` }
      : { ok: false, conflict: true }
  }

  if (op.op === 'remove_cell') {
    if (!item) return { ok: false, error: 'на обкладинці одне фото — його можна лише замінити' }
    const id = item.media_ids[op.cell]
    if (!id) return { ok: false, conflict: true }
    const c = withItem(s.c, k, { media_ids: item.media_ids.filter((_, i) => i !== op.cell), skip: addSkip(item.skip, [id]), note: null })
    return (await save(s, c, expected, 'photo_edit'))
      ? { ok: true, done: 'removed', message: `Фото ${op.cell + 1} прибрала з «${item.name}»` }
      : { ok: false, conflict: true }
  }

  if (op.op === 'own') {
    const items = op.items.slice(0, item ? CELLS : 1)
    if (!items.length) return { ok: false, error: 'немає фото' }
    const h = item ? hotelFor(item, s.hotels) : null
    const ids: string[] = []
    for (const i of items) ids.push(await insertOwnMedia({ hotel_id: h?.hotel_id ?? null, storage_path: i.path, width: i.width, height: i.height }))
    // без готелю в базі — фото «під назву пункту», щоб наступна «Інша фотка» / підбірка про це місце теж їх бачила
    if (item && !h) await db().from('media').update({ destination: item.name.slice(0, 120) }).in('media_id', ids)
    await Promise.all(ids.map((id) => notifyN8n({ media_id: id }, 'travellab-media-describe')))
    let c: CollParams
    if (!item) {
      const old = s.c.cover.media_id
      c = { ...s.c, cover: { ...s.c.cover, media_id: ids[0], skip: addSkip(s.c.cover.skip, old ? [old] : []) } }
    } else {
      const put = placeInto(item.media_ids, ids, op.cell)
      c = withItem(s.c, k, { media_ids: put.cells, skip: addSkip(item.skip, put.out), note: null, search: null })
    }
    return (await save(s, c, expected, 'own_photo'))
      ? { ok: true, done: 'added', message: !item ? 'Обкладинку замінила твоїм фото' : ids.length > 1 ? `Поставила ${ids.length} твоїх фото в «${item.name}»` : `Поставила твоє фото в «${item.name}»` }
      : { ok: false, conflict: true }
  }

  // swap: «Інша фотка» — спершу з того, що вже є; нема → агент
  const used = await usedElsewhere(s)
  const taken = collKeys(s)
  const ko = keyOf(s)
  // прибране / замінене Іра вже бачила й не захотіла — не повертаємо його на жоден слайд цієї підбірки (і на обкладинку теж)
  const rejected = [...(s.c.cover.skip ?? []), ...s.c.slides.flatMap((x) => x.skip ?? [])]
  const free = (pool: MediaRow[], skip: string[] | undefined) => {
    const skipK = new Set([...rejected, ...(skip ?? [])].map(ko))
    const seen = new Set<string>()
    return pool.filter((m) => { const key = ko(m.media_id); if (taken.has(key) || used.has(key) || skipK.has(key) || seen.has(key)) return false; seen.add(key); return true })
  }
  if (!item) {
    const pool = free(s.c.slides.flatMap((it) => poolFor(it, s.media, s.hotels)), s.c.cover.skip)
    if (!pool.length) return { ok: true, done: 'none', message: 'Інших фото для обкладинки поки немає — постав своє через «+ Свої фото»' }
    const old = s.c.cover.media_id
    const c = { ...s.c, cover: { ...s.c.cover, media_id: pool[0].media_id, skip: addSkip(s.c.cover.skip, old ? [old] : []) } }
    return (await save(s, c, expected, 'photo_edit')) ? { ok: true, done: 'swapped', message: 'Поставила інше фото на обкладинку' } : { ok: false, conflict: true }
  }
  const cell = op.cell === null || op.cell < 0 ? null : Math.min(op.cell, CELLS - 1)
  const need = item.media_ids.length === 0 ? CELLS : 1 // порожній слайд — одразу вся сітка
  const pool = free(poolFor(item, s.media, s.hotels), item.skip).slice(0, need)
  if (pool.length) {
    const put = placeInto(item.media_ids, pool.map((m) => m.media_id), cell)
    const c = withItem(s.c, k, { media_ids: put.cells, skip: addSkip(item.skip, put.out), note: null, search: null })
    return (await save(s, c, expected, 'photo_edit'))
      ? { ok: true, done: 'swapped', message: pool.length > 1 ? `Поставила ${pool.length} фото в «${item.name}»` : `Поставила інше фото в «${item.name}»` }
      : { ok: false, conflict: true }
  }
  return startSearch(s, k, cell, need)
}

// Агент шукає нові фото під пункт (WF-072 → WF-070): офіційний сайт готелю / фотосток для напрямку, без людей і логотипів
async function startSearch(s: State, k: number, cell: number | null, need: number): Promise<CollResult> {
  const item = s.c.slides[k]
  const h = hotelFor(item, s.hotels)
  const names = [item.name, h?.name].filter(Boolean).map((x) => String(x).toLowerCase())
  const mine = [...item.media_ids, ...(item.skip ?? []), ...s.media.filter((m) => m.destination && names.includes(m.destination.toLowerCase())).map((m) => m.media_id)]
  const job = {
    key: `coll-${k}`, name: h?.name || item.name, place: Boolean(item.place), kind: item.place ? 'place' : 'hotel',
    country: h?.country ?? countryOf(item.name), city: h?.city ?? null, website: h?.website ?? null,
    siblings: siblingsFor(item, s.c, s.hotels), need,
    exclude: [...new Set(mine.map((id) => srcUrl(s.byId.get(id))).filter(Boolean))],
  }
  const search = { id: randomUUID(), at: new Date().toISOString(), cell, need }
  await patchInPlace(s, k, { search, note: null })
  const sent = await notifyN8n({ plan_id: s.planId, search_id: search.id, job }, 'travellab-collection-photos')
  if (!sent) {
    await patchInPlace(s, k, { search: null, note: 'Агент пошуку зараз недоступний' })
    return { ok: true, done: 'none', message: `Інших фото для «${item.name}» поки немає, а агент пошуку зараз недоступний — постав своє через «+ Свої фото»` }
  }
  return { ok: true, done: 'searching', message: `Шукаю нові фото для «${item.name}» — з'являться тут приблизно за хвилину` }
}

// Відповідь агента (WF-072 → POST /api/publish {action:'coll_found'}): знайдене — у ту клітинку, з якої Іра просила, новою версією
export async function collFound(planId: string, searchId: string, added: string[], note: string): Promise<{ applied: boolean; reason?: string }> {
  if (added.length) await hashMissing(40).catch(() => null) // відбитки нових FND — щоб той самий кадр не став удруге
  const s = await load(planId)
  if (!s) return { applied: false, reason: 'пост змінився / не підбірка' }
  const raw = asCollection(s.rp.collection)
  const k = (raw?.slides ?? []).findIndex((x) => x.search?.id === searchId)
  if (k < 0) return { applied: false, reason: 'пошук уже не актуальний' }
  const item = s.c.slides[k]
  const search = raw!.slides[k].search!
  const taken = collKeys(s)
  const ko = keyOf(s)
  const fresh = [...new Set(added)].filter((id) => s.byId.get(id)?.storage_path && !taken.has(ko(id))).slice(0, Math.max(1, search.need))
  if (!fresh.length) {
    const why = String(note || '').trim()
    await patchInPlace(s, k, { search: null, note: `Агент не знайшов нових фото${why ? ` (${why.slice(0, 120)})` : ''}` })
    return { applied: false, reason: 'нічого нового' }
  }
  const put = placeInto(item.media_ids, fresh, search.cell)
  const c = withItem(s.c, k, { media_ids: put.cells, skip: addSkip(item.skip, put.out), note: null, search: null })
  return { applied: await save(s, c, null, 'photo_edit') }
}

