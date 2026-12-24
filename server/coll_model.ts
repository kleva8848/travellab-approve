// Підбірка (сет K) — модель сітки, спільна для рендеру (render.ts) і правок Іри (coll_edit.ts).
// Правки Іри 22.12: «на місце порожнього слайда нічого не поставиш», «інші фото, не лише з першого разу», «вставити своє вручну».
// Тут — без БД і без малювання: розкладка (що реально стоїть у кожній клітинці), ключ слайда, пул заміни, «фото вже в іншому пості».

export type CollSearch = { id: string; at: string; cell: number | null; need: number }
// Правки Іри 23.12: текст і шрифт на слайдах підбірки. `name` лишається ключем (знак, пошук фото) — те, що Іра переписала, лежить у `label`
export type CollFont = 'playfair' | 'playfair-bold' | 'montserrat'
export type CollSize = 'sm' | 'lg'
export type CollStyle = { font?: CollFont; size?: CollSize }
export const COLL_FONTS: CollFont[] = ['playfair', 'playfair-bold', 'montserrat']
export const COLL_TEXT_MAX = 80
export type CollItem = { name: string; label?: string | null; style?: CollStyle | null; place?: boolean; media_ids: string[]; skip?: string[]; search?: CollSearch | null; note?: string | null }
export type CollParams = { v: 1; cover: { media_id: string | null; num: number; title: string; sub?: string | null; style?: CollStyle | null; skip?: string[] }; slides: CollItem[] }
export type MediaRow = {
  media_id: string; storage_path: string | null; dup_of?: string | null; hotel_id?: string | null; destination?: string | null
  usage_count?: number | null; tags?: string[] | null; description?: string | null; type?: string | null
}
export type HotelRow = { hotel_id: string; name: string | null; country?: string | null; city?: string | null; website?: string | null; status?: string | null }

export const MAX_ITEMS = 9 // Instagram: до 10 слайдів разом з обкладинкою
export const CELLS = 4
// агент шукає ~30–60 с; довше 4 хв — вважаємо, що не відповів (n8n упав / перезапуск)
export const SEARCH_TTL_MS = 4 * 60 * 1000

export function asCollection(x: unknown): CollParams | null {
  const c = x as CollParams | null
  if (!c || typeof c !== 'object' || !c.cover || !Array.isArray(c.slides) || !c.slides.length) return null
  return c
}

// Ключ слайда для знака (render_params.wm_slides): не media_id — фото в сітці міняються, а налаштування знака має лишатись.
// Старі пости зберігали знак за media_ids[i] (і вони не збігались зі слайдами після пункту без фото) — читаємо і старий ключ.
export const collKey = (c: CollParams, i: number) => (i === 0 ? 'coll:cover' : `coll:${String(c.slides[i - 1]?.name ?? i)}`)

// Що реально стоїть у підбірці: кожен кадр (photo_key = dup_of ?? media_id) лише раз — обкладинка, далі пункти по черзі;
// фото без файлу відкидаємо; обкладинки нема → фото з пункту, де їх найбільше (≥ 2), а не повтор (Сет T2).
export function layoutCollection(c: CollParams, rows: MediaRow[]): { coverId: string | null; items: string[][] } {
  const pathOf = new Map(rows.filter((x) => x.storage_path).map((x) => [x.media_id, x.storage_path as string]))
  const keyOf = new Map(rows.map((x) => [x.media_id, x.dup_of || x.media_id]))
  const taken = new Set<string>()
  const once = (id: string | null | undefined): string | null => {
    if (!id || !pathOf.has(id)) return null
    const k = keyOf.get(id) ?? id
    if (taken.has(k)) return null
    taken.add(k)
    return id
  }
  let coverId = once(c.cover.media_id)
  const items = c.slides.slice(0, MAX_ITEMS).map((s) => (s.media_ids ?? []).map(once).filter((x): x is string => Boolean(x)).slice(0, CELLS))
  if (!coverId) {
    const rich = items.reduce((b, l, k) => (l.length > (items[b]?.length ?? 0) ? k : b), 0)
    if ((items[rich]?.length ?? 0) >= 2) coverId = items[rich].pop() ?? null
  }
  return { coverId, items }
}

// Записуємо в версію саме те, що Іра бачить: без дублів, без фото без файлу, обкладинка явно
export function normalize(c: CollParams, rows: MediaRow[]): CollParams {
  const lay = layoutCollection(c, rows)
  return {
    ...c,
    cover: { ...c.cover, media_id: lay.coverId },
    slides: c.slides.slice(0, MAX_ITEMS).map((s, k) => ({ ...s, media_ids: lay.items[k] ?? [] })),
  }
}

// post_versions.media_ids підбірки: обкладинка + перше фото кожного пункту (як пише WF-069) — для лічильників і «використаних»
export const collMediaIds = (c: CollParams) => [c.cover.media_id, ...c.slides.map((s) => s.media_ids[0])].filter((x): x is string => Boolean(x))

// ── назви (той самий алгоритм, що NAME_JS у n8n/photo_shared.mjs) ──
const GENERIC = new Set(['hotel', 'hotels', 'resort', 'resorts', 'spa', 'the', 'and', 'by', 'a', 'an', 'of', 'at', 'de', 'la', 'le', 'el', 'all', 'inclusive', 'suites', 'luxury', 'collection', 'готель', 'курорт'])
export const fold = (s: unknown) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’ʼ']/g, '').replace(/[^a-z0-9а-яіїєґ]+/g, ' ').trim()
const nameTokens = (s: unknown) => fold(s).split(' ').filter((w) => w && !GENERIC.has(w))
const hasToken = (f: string, t: string) => (t.length <= 2 ? ` ${f} `.includes(` ${t} `) : f.includes(t) || f.replace(/ /g, '').includes(t))
export const nameIn = (text: unknown, name: unknown) => { const toks = nameTokens(name); const f = fold(text); return toks.length > 0 && toks.every((t) => hasToken(f, t)) }
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[’ʼ']/g, '').replace(/\s+/g, ' ').trim()
const PLACE: [string, string][] = [['мальдів', 'maldives'], ['сейшел', 'seychelles'], ['маврик', 'mauritius'], ['занзібар', 'tanzania'], ['zanzibar', 'tanzania'], ['танзан', 'tanzania'],
  ['шрі-ланк', 'sri lanka'], ['шрі ланк', 'sri lanka'], ['шри-ланк', 'sri lanka'], ['греці', 'greece'], ['корфу', 'greece'], ['пелопоннес', 'greece'], ['бора-бора', 'french polynesia'],
  ['полінез', 'french polynesia'], ['сардин', 'italy'], ['італі', 'italy'], ['оае', 'uae'], ['дубай', 'uae'], ['таїланд', 'thailand'], ['балі', 'indonesia'], ['кені', 'kenya'], ['марокко', 'morocco']]
export const countryOf = (name: string) => { const n = norm(name); const hit = PLACE.find(([k]) => n.includes(k)); return hit ? hit[1] : null }

// Готель з бази для пункту: точна назва або назва готелю повністю в назві пункту (і навпаки)
export function hotelFor(it: CollItem, hotels: HotelRow[]): HotelRow | null {
  if (it.place) return null
  const n = fold(it.name)
  return hotels.find((h) => h.name && fold(h.name) === n) ?? hotels.find((h) => h.name && (nameIn(it.name, h.name) || nameIn(h.name, it.name))) ?? null
}

// Пул заміни для пункту — той самий порядок, що poolFor у WF-069: свої фото готелю Іри → знайдені агентом під цю назву →
// (напрямок) фото Іри з готелів цієї країни. Позначені «rejected» не беремо.
export function poolFor(it: CollItem, media: MediaRow[], hotels: HotelRow[]): MediaRow[] {
  const ok = media.filter((m) => m.storage_path && (m.type == null || m.type === 'photo') && !(Array.isArray(m.tags) && m.tags.includes('rejected')))
  const h = hotelFor(it, hotels)
  const byUse = (a: MediaRow, b: MediaRow) => (a.usage_count ?? 0) - (b.usage_count ?? 0)
  const own = h ? ok.filter((m) => m.hotel_id === h.hotel_id).sort(byUse) : []
  const key = norm(it.name)
  const keys = [key, h?.name ? norm(h.name) : ''].filter(Boolean) // агент пише destination = назва готелю з бази, якщо він є
  const byName = ok.filter((m) => !m.hotel_id && m.destination && (keys.includes(norm(m.destination)) || (it.place && norm(m.destination).includes(key))))
  const country: MediaRow[] = []
  if (it.place) {
    const c = countryOf(it.name) ?? norm(it.name)
    const lists = hotels.filter((x) => norm(x.country) === c && x.status !== 'Inactive').map((x) => ok.filter((m) => m.hotel_id === x.hotel_id).sort(byUse))
    for (let k = 0; lists.some((l) => l[k]); k++) for (const l of lists) if (l[k]) country.push(l[k])
  }
  const seen = new Set<string>()
  return [...own, ...byName, ...country].filter((m) => (seen.has(m.media_id) ? false : (seen.add(m.media_id), true)))
}

// Сусіди для агента (щоб на «Meliá» не взяв кадри іншого готелю того ж курорту): інші готелі підбірки + готелі того ж міста з бази
export function siblingsFor(it: CollItem, c: CollParams, hotels: HotelRow[]): string[] {
  if (it.place) return []
  const h = hotelFor(it, hotels)
  const me = nameTokens(it.name).join(' ')
  const t = new Set(nameTokens(it.name))
  const same = hotels.filter((x) => x.name && nameTokens(x.name).join(' ') !== me
    && ((h?.city && x.city && fold(x.city) === fold(h.city)) || nameTokens(x.name).filter((w) => t.has(w)).length >= 2)).map((x) => String(x.name))
  return [...new Set([...same.slice(0, 8), ...c.slides.filter((o) => o !== it && !o.place).map((o) => o.name)])].slice(0, 10)
}

// Посилання на джерело знайденого фото (WF-070 пише його в кінець description) — агенту «не бери ці самі»
export const srcUrl = (m: MediaRow | undefined) => (String(m?.description ?? '').match(/https?:\/\/\S+$/) ?? [''])[0]

// ── «фото вже стоїть в іншому пості» (Сет T2, USED_JS): у роботі — у вікні REPEAT_DAYS, опубліковані — за REPEAT_DAYS, та сама платформа ──
export const T2 = { REPEAT_DAYS: 90, LOOKBACK_DAYS: 180 }
export const T2_ACTIVE = ['ready_for_review', 'changes_requested', 'approved', 'needs_data', 'regenerating', 'generating', 'planned']
export type PlanUse = { id: string; platform: string | null; review_status: string | null; scheduled_for: string | null; published_at: string | null; ver: { media_ids: string[] | null; render_params: Record<string, unknown> | null } | null }
export const planPhotos = (p: PlanUse): string[] => {
  const col = asCollection(p.ver?.render_params?.collection)
  if (col) return [col.cover.media_id, ...col.slides.flatMap((s) => s.media_ids ?? [])].filter((x): x is string => Boolean(x))
  return (p.ver?.media_ids ?? []).filter(Boolean)
}
export function usedKeys(plans: PlanUse[], keyOfId: (id: string) => string, me: { plan_id: string; platform: string }, now = Date.now()): Set<string> {
  const cut = now - T2.REPEAT_DAYS * 86400000
  const out = new Set<string>()
  for (const p of plans) {
    if (!p?.id || p.id === me.plan_id) continue
    if (me.platform && p.platform && p.platform !== me.platform) continue
    const live = T2_ACTIVE.includes(String(p.review_status)) && (!p.scheduled_for || Date.parse(p.scheduled_for) >= cut)
    const pub = Boolean(p.published_at) && Date.parse(String(p.published_at)) >= cut
    if (!live && !pub) continue
    for (const id of planPhotos(p)) out.add(keyOfId(id))
  }
  return out
}

// Куди ставити нові фото на слайді пункту: вибрана клітинка → порожні → решта після вибраної (по колу). Повертає нову сітку.
export function placeInto(cells: string[], fresh: string[], cell: number | null): { cells: string[]; out: string[] } {
  const next = [...cells]
  const out: string[] = []
  const len = next.length
  const sel = cell !== null && cell >= 0 && cell < CELLS ? Math.min(cell, len) : null // клітинка за межами сітки = перша порожня
  const order: number[] = []
  if (sel !== null) order.push(sel)
  for (let k = len; k < CELLS; k++) if (!order.includes(k)) order.push(k)
  for (let s = 1; s <= CELLS; s++) { const k = ((sel ?? 0) + s) % CELLS; if (k < len && !order.includes(k)) order.push(k) }
  if (sel === null) for (let k = 0; k < len; k++) if (!order.includes(k)) order.push(k)
  fresh.slice(0, CELLS).forEach((id, i) => {
    const k = order[i]
    if (k === undefined) return
    if (k < next.length) { out.push(next[k]); next[k] = id } else next.push(id)
  })
  return { cells: next.slice(0, CELLS), out }
}
