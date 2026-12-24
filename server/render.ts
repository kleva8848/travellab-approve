import { createHash } from 'node:crypto'
import sharp, { type OverlayOptions } from 'sharp'
import { db, getSettings } from './http.js'
import { calmZone, softVeil, type Band, type Zone } from './look.js'
import { specLayer, swipeHint, textLayer, type PhotoSpec, type PhotoText, type SpecBlock } from './overlay.js'
import { isStyle, loadPresets, pickStyle, PRESETS, STYLE_KEYS, type Preset, type StyleKey, type VisualStyle } from './presets.js'
import { CREAM, FONT, GAP, GRAPH, wordCount } from './typo.js'
import { LEGIBLE_MIN, legibility } from './legible.js'
import { addWatermark, watermarkTag, type WmKind } from './watermark.js'
import { collectionFrame, type CollectionText } from './collection.js'
import { asCollection, collKey, layoutCollection, SEARCH_TTL_MS, type CollParams } from './coll_model.js'

const BUCKET = 'post-media'

// Готовий файл для публікації (фаза 6c). Відповідь Іри 09.10 на п. 8–9: «з текстом, з обробкою, як у тесті; текст всюди — і IG, і TG».
// Усі фото — м'яка обробка (look.py soft: лише яскравість, кольори як в оригіналі) + біла рамка (round6: ~30px на 1080).
// Перше фото — вуаль від краю + текст, який придумує агент (n8n «Photo text»: заголовок + готель/місце, зона без людей).
// Фото 2–10 каруселі — короткий підпис до кожного фото (той самий шрифт, дрібніше).
// Instagram / Threads — обріз 4:5 1080×1350 з розумним кадруванням; Telegram — пропорції оригіналу, довга сторона 1600.
const FRAME = 30 / 1080
const FEED = { w: 1080, h: 1350 }
const TG_LONG = 1600
const TG_VIDEO_LONG = 1280 // відео в Telegram: довга сторона менша, щоб файл був легкий
// Сторіз 9:16 (той самий стиль). Згори й знизу Instagram кладе аватар і поле відповіді — текст відсуваємо на ~9% висоти
const STORY = { w: 1080, h: 1920 }
const STORY_SAFE = 0.09
// Версія оформлення в назві файлу: змінили вигляд (r2 — підписи на кожному фото каруселі; r3 — вуаль під текстом за яскравістю; r4 — без розриву «2–4» і висячих «у», «на»; r7 — один шрифт скрізь, 18.12.2026; r8 — гайд Іри Playfair + Montserrat, 21.12.2026) → старі готові фото не беремо з кешу
const REV = 'r8'

// Ручні правки Іри до конкретного фото (чипи під фото) — render_params.photo_edits[media_id]
// text: 'on' — Іра повернула напис («поверни напис»): є навіть на пості без напису за брендбуком і не прибирається через читабельність
export type PhotoEdit = { text?: 'off' | 'on' | 'top' | 'bottom'; look?: 'none'; crop?: 'centre' | 'north' | 'south'; title?: string; kicker?: string; veil?: 'more' | 'less'; bright?: 'up' | 'down'; size?: 'bigger' | 'smaller'; width?: 'wide' | 'narrow' }
// Знак на фото поста — вибір Іри на весь пост (render_params.wm). Дефолт — горизонтальний wm1:
// рукописний wm3 Іра 19.10 назвала громіздким. 'off' — без знака
export type PostWm = 'wm1' | 'wm3' | 'off'
export const POST_WM: PostWm[] = ['wm1', 'wm3', 'off']
const postWm = (v: unknown): WmKind | null => (v === 'off' ? null : v === 'wm3' ? 'wm3' : 'wm1')
// Знак по слайдах (правка Іри 22.12): на обкладинці за замовчуванням БЕЗ знака (псує візуал), на решті слайдів — є.
// Іра сама вмикає/вимикає знак на будь-якому фото: render_params.wm_slides[media_id] = true / false (нема ключа — дефолт)
export const wmDefaultOn = (isCover: boolean) => !isCover
export function slideWm(params: Record<string, unknown>, id: string, isCover: boolean, kind: WmKind | null): WmKind | null {
  if (!kind) return null
  const o = ((params.wm_slides as Record<string, boolean> | undefined) ?? {})[id]
  return (typeof o === 'boolean' ? o : wmDefaultOn(isCover)) ? kind : null
}
// Ключ знака слайда підбірки: новий (coll:…) або старий (media_ids[i]), якщо Іра ставила знак до 22.12
function wmKeyOf(params: Record<string, unknown>, c: CollParams, i: number, mediaIds: string[] | null): string {
  const key = collKey(c, i)
  const wm = (params.wm_slides as Record<string, boolean> | undefined) ?? {}
  const legacy = mediaIds?.[i]
  return typeof wm[key] !== 'boolean' && legacy && typeof wm[legacy] === 'boolean' ? legacy : key
}
const CROP = { centre: sharp.gravity.centre, north: sharp.gravity.north, south: sharp.gravity.south } as const

// Кадр без тексту: розмір під платформу, біла рамка, кроп. Окремо від тексту — редактор Іри (сет 5) малює прев'ю
// на тому самому кадрі десятки разів, тож кадр кешується (див. baseFor)
export type Base = { w: number; h: number; pad: number; inset: number; iw: number; ih: number; crop: Buffer }
export async function base(src: Buffer, platform: string, edit: PhotoEdit = {}, video = false): Promise<Base> {
  // Спершу поворот за EXIF — далі розміри вже «як бачить людина»
  const { data, info } = await sharp(src).rotate().toBuffer({ resolveWithObject: true })
  let w = FEED.w
  let h = FEED.h
  if (platform === 'telegram') {
    const scale = Math.min(1, (video ? TG_VIDEO_LONG : TG_LONG) / Math.max(info.width, info.height))
    w = Math.round(info.width * scale)
    h = Math.round(info.height * scale)
    if (video) { w -= w % 2; h -= h % 2 } // H.264 yuv420p: парні розміри
  }
  if (platform === 'story') { w = STORY.w; h = STORY.h }
  const inset = platform === 'story' ? Math.round(h * STORY_SAFE) : 0
  const pad = Math.round((platform === 'telegram' ? Math.max(w, h) : w) * FRAME)
  const iw = w - 2 * pad
  const ih = h - 2 * pad
  const position = edit.crop ? CROP[edit.crop] : sharp.strategy.attention
  const crop = await sharp(data).resize(iw, ih, { fit: 'cover', position }).removeAlpha().toColourspace('srgb').raw().toBuffer()
  return { w, h, pad, inset, iw, ih, crop }
}

// spec — текст Іри з редактора (photo_spec): замість тексту агента, будь-де на фото, вуаль іде за блоком.
// look — шрифтова пара поста (сет 6, server/presets.ts) для тексту агента; null — старий вигляд (classic)
export async function frame(src: Buffer, platform: string, text?: PhotoText | null, hint?: string | null, edit: PhotoEdit = {}, wm: WmKind | null = null, spec?: PhotoSpec | null, look?: Preset | null, swipe = false, opt: ComposeOpt = {}): Promise<Buffer> {
  return compose(await base(src, platform, edit), text, hint, edit, wm, spec, look, swipe, opt)
}

// legible — перевірка читабельності тексту агента (Сет T1); report — що вирішив ланцюжок (render() кладе позначку «напис прибрано»)
type ComposeOpt = { legible?: boolean; report?: (r: LegibleOut) => void }

export async function compose(b: Base, text: PhotoText | null | undefined, hint: string | null | undefined, edit: PhotoEdit, wm: WmKind | null, spec?: PhotoSpec | null, look?: Preset | null, swipe = false, opt: ComposeOpt = {}): Promise<Buffer> {
  const { w, h, pad, inset, iw, ih, crop } = b
  if (edit.text === 'off') { text = null; spec = null }
  if (edit.text === 'top' || edit.text === 'bottom') hint = edit.text
  let zone: Zone | null
  let toned: Buffer
  let layer: Buffer | null
  if (spec) {
    layer = await specLayer(w, h, spec, pad, inset)
    if (swipe) layer = await withSwipe(layer, w, h, pad, inset, spec.color)
    zone = layer ? { zone: spec.y < 0.5 ? 'top' : 'bottom', text: spec.color, source: 'hint' } : null
    toned = softVeil(crop, iw, ih, zone, undefined, undefined, layer ? await textBand(layer, w, h, pad) : null, edit.look !== 'none', { bright: edit.bright, free: { strength: spec.veil } })
  } else if (look && text?.title) {
    // Текст агента шрифтовою парою поста: той самий шар, що в редакторі Іри; вуаль — як у старого тексту агента (від краю).
    // legible: не читається → ланцюжок T1 (колір / вуаль / місце / розмір) або без напису
    const a: AgentPick = opt.legible ? await legibleAgent(b, text, hint, edit, look) : { ...(await agentSpec(b, text, hint, edit, look)), veil: null, step: null, dropped: false, score: null }
    opt.report?.({ step: a.step, dropped: a.dropped, score: a.score })
    layer = a.dropped ? null : swipe ? await withSwipe(a.layer, w, h, pad, inset, a.zone.text) : a.layer
    zone = a.dropped ? null : a.zone
    toned = softVeil(crop, iw, ih, zone, undefined, undefined, layer ? await textBand(layer, w, h, pad) : null, edit.look !== 'none', a.veil !== null ? { bright: edit.bright, free: { strength: a.veil } } : { veil: edit.veil, bright: edit.bright })
  } else {
    zone = text?.title ? await calmZone(await sharp(crop, { raw: { width: iw, height: ih, channels: 3 } }).png().toBuffer(), hint) : null
    // Текст рендеримо першим: його рядки = смуга, яку вуаль має накрити повністю
    layer = zone && text ? await textLayer(w, h, text, zone, pad, inset, { size: edit.size, width: edit.width }) : null
    if (swipe && zone) layer = await withSwipe(layer, w, h, pad, inset, zone.text)
    toned = softVeil(crop, iw, ih, zone, undefined, undefined, layer ? await textBand(layer, w, h, pad) : null, edit.look !== 'none', { veil: edit.veil, bright: edit.bright })
  }
  let img = sharp(toned, { raw: { width: iw, height: ih, channels: 3 } }).extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#ffffff' })
  if (layer) img = sharp(await img.png().toBuffer()).composite([{ input: layer }])
  if (wm) img = sharp(await addWatermark(await img.png().toBuffer(), wm, zone?.zone ?? null, pad, inset))
  return img.jpeg({ quality: 92, mozjpeg: true }).toBuffer()
}

// ───────────── Відео-слайд каруселі (сет 2 «Відео в каруселі») ─────────────
// Той самий рушій, що compose(), але замість готового кадру повертає ШАРИ для ffmpeg (воркер montage-test/carousel_worker.py):
//   відео → scale/crop до iw×ih → pad білим до w×h → overlay veil.png → overlay frame.png
// frame.png — біла рамка з прозорим вікном + текст + знак; veil.png — напівпрозора вуаль у смузі тексту (вікно, без тону кольору).
// Зона тексту, вуаль і знак рахуються по постеру (кадр ~1 с) — текст статичний на весь кліп. Без «підкручування» кольору: tone=false.
export type VideoSlideParams = {
  text?: (PhotoText & { zone_hint?: string | null }) | null
  spec?: PhotoSpec | null
  edit?: PhotoEdit
  wm?: WmKind | null
  look?: Preset | null
  swipe?: boolean // слайд 1 каруселі з >1 слайдів: «гортай →» під текстом
}
export type VideoSlideLayers = { frame: Buffer; veil: Buffer; geo: { w: number; h: number; pad: number; iw: number; ih: number; crop: 'centre' | 'north' | 'south' }; preview: Buffer }

export async function videoSlideLayers(poster: Buffer, platform: string, params: VideoSlideParams = {}): Promise<VideoSlideLayers> {
  // Кроп відео — завжди за гравітацією (ffmpeg не вміє «attention»): без правки Іри — по центру, і зону тексту міряємо на такому ж кадрі
  const edit: PhotoEdit = { ...(params.edit ?? {}), crop: params.edit?.crop ?? 'centre' }
  const b = await base(poster, platform, edit, true)
  const { w, h, pad, inset, iw, ih, crop } = b
  let text = params.text ?? null
  let spec = params.spec ?? null
  let hint = text?.zone_hint ?? null
  if (edit.text === 'off') { text = null; spec = null }
  if (edit.text === 'top' || edit.text === 'bottom') hint = edit.text
  let zone: Zone | null
  let layer: Buffer | null
  let band: Band | null = null
  let adj: { veil?: 'more' | 'less'; bright?: 'up' | 'down'; free?: { strength: number | null } }
  if (spec) {
    layer = await specLayer(w, h, spec, pad, inset)
    if (params.swipe) layer = await withSwipe(layer, w, h, pad, inset, spec.color)
    zone = layer ? { zone: spec.y < 0.5 ? 'top' : 'bottom', text: spec.color, source: 'hint' } : null
    band = layer ? await textBand(layer, w, h, pad) : null
    adj = { bright: edit.bright, free: { strength: spec.veil } }
  } else if (params.look && text?.title) {
    const a = await agentSpec(b, text, hint, edit, params.look)
    layer = params.swipe ? await withSwipe(a.layer, w, h, pad, inset, a.zone.text) : a.layer
    zone = a.zone
    band = layer ? await textBand(layer, w, h, pad) : null
    adj = { veil: edit.veil, bright: edit.bright }
  } else {
    zone = text?.title ? await calmZone(await sharp(crop, { raw: { width: iw, height: ih, channels: 3 } }).png().toBuffer(), hint) : null
    layer = zone && text ? await textLayer(w, h, text, zone, pad, inset, { size: edit.size, width: edit.width }) : null
    if (params.swipe && zone) layer = await withSwipe(layer, w, h, pad, inset, zone.text)
    band = layer ? await textBand(layer, w, h, pad) : null
    adj = { veil: edit.veil, bright: edit.bright }
  }
  const rowsM = new Float32Array(ih)
  const toned = softVeil(crop, iw, ih, zone, undefined, undefined, band, false, adj, rowsM)

  // veil.png: кольір і сила рядка — ті самі, що в softVeil (світлий текст → чорна вуаль m; темний → біла m·0.45)
  const dark = zone?.text === 'dark'
  const v = Buffer.alloc(w * h * 4)
  for (let row = 0; row < ih; row++) {
    const a = Math.round(Math.min(1, rowsM[row] * (dark ? 0.45 : 1)) * 255)
    if (!a) continue
    for (let col = 0; col < iw; col++) {
      const o = ((row + pad) * w + pad + col) * 4
      if (dark) { v[o] = 255; v[o + 1] = 255; v[o + 2] = 255 }
      v[o + 3] = a
    }
  }
  const veil = await sharp(v, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()

  // Знак рахуємо по готовому кадру «постер + вуаль + текст» (як compose) — лише його шар
  let img = sharp(toned, { raw: { width: iw, height: ih, channels: 3 } }).extend({ top: pad, bottom: pad, left: pad, right: pad, background: '#ffffff' })
  if (layer) img = sharp(await img.png().toBuffer()).composite([{ input: layer }])
  const shot = await img.png().toBuffer()
  const wmLayer = params.wm ? await addWatermark(shot, params.wm, zone?.zone ?? null, pad, inset, true) : null

  // frame.png: біла рамка з прозорим вікном
  const f = Buffer.alloc(w * h * 4, 255)
  for (let row = pad; row < pad + ih; row++) f.fill(0, (row * w + pad) * 4, (row * w + pad + iw) * 4)
  const overlays: OverlayOptions[] = []
  if (layer) overlays.push({ input: layer })
  if (wmLayer) overlays.push({ input: wmLayer })
  const frameImg = sharp(f, { raw: { width: w, height: h, channels: 4 } })
  const frame = await (overlays.length ? sharp(await frameImg.png().toBuffer()).composite(overlays) : frameImg).png().toBuffer()
  // preview — як виглядатиме постер із текстом і знаком (для звірки з фото того ж поста)
  const preview = await sharp(shot).composite(wmLayer ? [{ input: wmLayer }] : []).jpeg({ quality: 92 }).toBuffer()
  return { frame, veil, geo: { w, h, pad, iw, ih, crop: edit.crop as 'centre' | 'north' | 'south' }, preview }
}

// Правка Іри 22.12: «забрати значок, який він сам собі присвоїв» — «гортай →» на першому слайді більше не малюємо (ніде: апка, файли в чат,
// відео-слайд на воркері — той бере swipe лише з цього прапорця). Повернути — true; хеш слайда без swipe1, тож файли перемалюються самі.
const SWIPE_HINT = false
// «гортай →» під блоком тексту на відстані GAP (одна відстань), по центру. Знизу нема місця (текст внизу кадру) → над блоком.
// Малюємо ПЕРЕД вуаллю, тож смуга вуалі накриває і підказку
async function withSwipe(layer: Buffer | null, w: number, h: number, pad: number, inset: number, color: 'light' | 'dark'): Promise<Buffer | null> {
  if (!layer) return layer
  const r = await rows(layer, w, h)
  if (!r) return layer
  const hint = await swipeHint(w, pad, color)
  const gap = Math.round(w * GAP)
  let top = r.y1 + gap
  if (top + hint.h > h - pad - inset - Math.round(h * 0.03)) top = r.y0 - gap - hint.h
  top = Math.max(pad + inset, top)
  return sharp(layer).composite([{ input: hint.png, left: Math.round((w - hint.w) / 2), top }]).png().toBuffer()
}

// Перший і останній рядок з непрозорими пікселями шару тексту → у координатах фото без рамки
async function textBand(layer: Buffer, w: number, h: number, pad: number): Promise<Band | null> {
  const r = await rows(layer, w, h)
  return r && { y0: Math.max(0, r.y0 - pad), y1: Math.min(h - 2 * pad - 1, r.y1 - pad) }
}
async function rows(layer: Buffer, w: number, h: number): Promise<Band | null> {
  const a = await sharp(layer).ensureAlpha().extractChannel(3).raw().toBuffer()
  let y0 = -1
  let y1 = -1
  for (let row = 0; row < h; row++) {
    let on = false
    for (let col = 0; col < w; col += 2) if (a[row * w + col] > 40) { on = true; break }
    if (on) { if (y0 < 0) y0 = row; y1 = row }
  }
  return y0 < 0 ? null : { y0, y1 }
}

// Текст на фото = продовження тексту поста (08.12): один запит role=story на всю карусель → render_params.photo_story.
// for_text — нормалізований хеш тексту поста, для якого агент писав (різниця лише в пробілах/розділових не рахується);
// media_key — порядок слайдів у запиті; fixed_ids — слайди Іри, які агент не чіпав; items — за media_id (не за номером)
type Caption = { title: string; zone_hint: string | null }
export type PhotoStory = {
  for_text: string; media_key: string; fixed_ids: string[]
  cover: { title: string; kicker?: string; zone_hint: string | null } | null
  items: Record<string, Caption>
  cover_cta: string; lint: string[]; attempts: number; at: string
  stale?: boolean // n8n не відповів: лишились старі підписи, вони можуть не відповідати новому тексту
  failed_for?: string // хеш тексту, для якого n8n не відповів: на кожному рендері не повторюємо
  updated?: boolean // підписи оновлено під нову правку тексту поста → позначка + «повернути попередній»
  reverted?: boolean
  filled_key?: string // склад фото, для якого вже дописували підписи новим слайдам (правка 22.12) — не кличемо агента на кожному рендері
}
// clean — пост без напису за брендбуком (ритм сітки 1 з 3); dropped — номери слайдів, де напис прибрано, бо не читався (Сет T1)
export type StoryNote = { stale: boolean; updated: boolean; lint: string[]; can_revert: boolean; reverted: boolean; clean?: boolean; dropped?: number[] }
const hasContent = (s: PhotoStory | undefined | null): s is PhotoStory => Boolean(s && (s.cover?.title || Object.keys(s.items ?? {}).length))
const normHash = (t: string) => createHash('sha1').update(t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')).digest('hex').slice(0, 12)

// Виклик n8n «Photo text». null — n8n не налаштований / не відповів (фото все одно підуть: м'яко + рамка)
async function photoHook(body: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown> | null> {
  const secret = process.env.N8N_WEBHOOK_SECRET
  const s = await getSettings(['n8n_webhook_base', 'photo_text_path'])
  const base = typeof s.n8n_webhook_base === 'string' ? s.n8n_webhook_base.replace(/\/$/, '') : ''
  if (!base || !secret) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    // photo_text_path у settings — лише на час тесту (вебхук тестової копії travellab-photo-text-v2); дефолт — прод WF-049
    const path = [process.env.PHOTO_TEXT_PATH, s.photo_text_path].find((x): x is string => typeof x === 'string' && /^[\w-]+$/.test(x)) ?? 'travellab-photo-text'
    const r = await fetch(`${base}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-TL-Secret': secret },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    return r.ok ? ((await r.json()) as Record<string, unknown>) : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

const sign = async (path: string) => {
  const r = await db().storage.from(BUCKET).createSignedUrl(path, 600)
  if (r.error) throw r.error
  return r.data.signedUrl
}

type PostInfo = { text: string; platform: string; hotel: string | null }

type StoryIn = { id: string; path: string; video: boolean; fixed: string | null }
type StoryGot = Pick<PhotoStory, 'cover' | 'items' | 'cover_cta' | 'lint' | 'attempts'>

// Один запит на всю карусель: фото й відео-постери по черзі; слайди Іри — fixed (агент їх не переписує)
async function requestStory(post: PostInfo, slides: StoryIn[]): Promise<StoryGot | null> {
  const urls = await Promise.all(slides.map((x) => sign(x.path)))
  const j = await photoHook({ role: 'story', ...post, slides: slides.map((x, i) => ({ image_url: urls[i], ...(x.video ? { video: true } : {}), ...(x.fixed ? { fixed: x.fixed } : {}) })) }, 45000)
  if (!j || !Array.isArray(j.slides)) return null
  const str = (v: unknown) => String(v ?? '').trim()
  const c = j.cover as { title?: string; kicker?: string; zone?: string | null } | null
  const cover = !slides[0].fixed && str(c?.title) ? { title: str(c?.title), ...(str(c?.kicker) ? { kicker: str(c?.kicker) } : {}), zone_hint: c?.zone ?? null } : null
  const items: Record<string, Caption> = {}
  slides.forEach((x, i) => {
    if (i === 0 || x.fixed) return
    const e = (j.slides as { title?: string; zone?: string | null }[])[i - 1]
    if (str(e?.title)) items[x.id] = { title: str(e?.title), zone_hint: e?.zone ?? null }
  })
  if (!cover && !Object.keys(items).length) return null
  return { cover, items, cover_cta: str(j.cover_cta), lint: Array.isArray(j.lint) ? (j.lint as unknown[]).map(str).filter(Boolean).slice(0, 8) : [], attempts: Number(j.attempts) || 1 }
}

// Правка тексту поста може прийти двічі поспіль: відповідь агента кладемо лише в ту версію, чий текст ще збігається з тим, для якого писали
async function saveStory(planId: string, versionId: string, forText: string, patch: Record<string, unknown>): Promise<void> {
  const cp = await db().from('content_plan').select('current_version_id').eq('id', planId).maybeSingle()
  if (cp.error) throw cp.error
  const id = cp.data?.current_version_id ?? versionId
  const v = await db().from('post_versions').select('id, text, render_params').eq('id', id).maybeSingle()
  if (v.error) throw v.error
  if (!v.data || normHash(String(v.data.text ?? '')) !== forText) return // застаріла відповідь — відкидаємо
  const r = await db().from('post_versions').update({ render_params: { ...((v.data.render_params as Record<string, unknown>) ?? {}), ...patch } }).eq('id', v.data.id)
  if (r.error) throw r.error
}

export type RenderedFile = { name: string; buf: Buffer; video?: boolean }
// pending — відео-слайди, які ще не готові (prep / накладання тексту); failed — перше зрозуміле повідомлення, якщо відео не вдалось
type Rendered = { text: string; platform: string; files: RenderedFile[]; photo_text: string | null; pending: number; failed: string | null }
// Відео-слайд (SQL 028): src = постер (по ньому рахуємо зону тексту), file = нормалізований mp4, key = ключ готового рендеру
type SlideVideo = { file: string; key: string; platform: 'instagram' | 'telegram'; params: VideoSlideParams & { first: boolean } }
type Slide = { id: string; i: number; src: string; path: string; wm: WmKind | null; swipe?: boolean; legible?: boolean; text: (PhotoText & { zone_hint?: string | null }) | null; spec: PhotoSpec | null; look: Preset | null; video?: SlideVideo; coll?: { srcs: string[]; t: CollectionText } }
type VideoMeta = { status: string | null; error: string | null; dur: number | null; poster: string | null; file: string | null }
type Prepared = { planId: string; videos: Map<string, VideoMeta>; ids: string[]; text: string; platform: string; versionNo: number; edits: Record<string, PhotoEdit>; wm: WmKind | null; wmStory: WmKind | null; first: string | undefined; slides: Slide[]; cover: (PhotoText & { zone_hint?: string | null }) | null; style: VisualStyle; presets: Record<StyleKey, Preset>; storyNote: StoryNote | null; clean: boolean; coll?: CollMeta[] }
// Слайд підбірки для апки: що в кожній клітинці (правки Іри 22.12)
type CollMeta = { key: string; kind: 'cover' | 'item'; name: string; text: string; sub: string; font: string | null; size: string | null; cells: string[]; paths: string[]; wm: boolean; searching: boolean; note: string | null }
export type CollSlideView = Omit<CollMeta, 'paths' | 'cells'> & { cells: { media_id: string; url: string | null }[] }

// Кеш експорту по слайду: ім'я файлу = хеш (фото + текст на ньому + правки + знак + платформа). Одна правка перемальовує лише свій слайд,
// а не всі 10; правка тексту поста не чіпає фото (текст на фото не залежить від тексту поста)
// Спека Іри (photo_spec) — у хеші лише якщо є: старі слайди без неї зберігають свої імена файлів (кеш не злітає).
// Шрифтова пара (сет 6) — теж лише якщо є: classic-слайди лишають свої файли; «Запам'ятати для всіх» перемальовує пости цього стилю
const slideHash = (platform: string, tag: string, s: { id: string; text: unknown; spec?: PhotoSpec | null; look?: Preset | null; swipe?: boolean; legible?: boolean }, edit: PhotoEdit | undefined) => {
  const a: unknown[] = s.spec ? [REV, platform, tag, s.id, s.spec, edit ?? null] : s.look ? [REV, platform, tag, s.id, s.text, edit ?? null, s.look] : [REV, platform, tag, s.id, s.text, edit ?? null]
  if (s.swipe) a.push('swipe1') // «гортай →» на слайді 1: лише в хеші, якщо є — старі файли лишаються з кешу
  if (s.legible) a.push(`legible${LEGIBLE_MIN}`) // перевірка читабельності (Сет T1): лише незатверджені пости, затверджені беруть старий кеш
  return createHash('sha1').update(JSON.stringify(a)).digest('hex').slice(0, 16)
}
const exportPath = (planId: string, hash: string) => `exports/${planId}/${REV}_${hash}.jpg`
const dropMark = (path: string) => path.replace(/\.jpg$/, '.drop')

// ───────────── Підбірка (сет K, 19.12.2026) ─────────────
// render_params.collection пише n8n «Collection Build»: обкладинка (фото, цифра, тема, підрядок) + слайд на пункт (назва, до 4 фото).
// post_versions.media_ids = [фото обкладинки, перше фото кожного пункту] — для публікації й лічильників; повний склад сіток — тут.
// Агент «текст на фото» (role=story) і правки чипами для підбірки не працюють: на слайдах лише цифра/тема й назви.
type VersionRow = { id: string; text: string | null; media_ids: string[] | null; render_params: Record<string, unknown> | null }
async function prepareCollection(planId: string, platform: string, versionNo: number, v: VersionRow, c: CollParams, presets: Record<StyleKey, Preset>): Promise<Prepared> {
  const slidesIn = c.slides.slice(0, 9) // Instagram: до 10 слайдів разом з обкладинкою
  const all = [...new Set([c.cover.media_id, ...slidesIn.flatMap((s) => s.media_ids ?? [])].filter((x): x is string => Boolean(x)))]
  // select * — щоб і до SQL 031 (без колонки dup_of) запит не падав
  const m = all.length ? await db().from('media').select('*').in('media_id', all) : { data: [], error: null }
  if (m.error) throw m.error
  const rows = (m.data ?? []) as { media_id: string; storage_path: string | null; dup_of?: string | null }[]
  const pathOf = new Map(rows.filter((x) => x.storage_path).map((x) => [x.media_id, x.storage_path as string]))
  // Сет T2: той самий кадр у підбірці лише раз; обкладинки нема → фото з найбагатшого пункту (coll_model.layoutCollection — та сама розкладка, що бачать правки Іри)
  const { coverId, items } = layoutCollection(c, rows)
  const params = v.render_params ?? {}
  const tag = await watermarkTag()
  const wm: WmKind | null = !tag ? null : postWm(params.wm)
  const coverSrc = coverId ? pathOf.get(coverId) : undefined
  const spec: { id: string; srcs: string[]; t: CollectionText }[] = [
    { id: coverId ?? 'coll-cover', srcs: coverSrc ? [coverSrc] : [], t: { kind: 'cover', num: Number(c.cover.num) || slidesIn.length, title: String(c.cover.title || ''), sub: c.cover.sub ?? null, ...(c.cover.style ? { style: c.cover.style } : {}) } },
    ...slidesIn.map((s, k) => ({ id: items[k][0] ?? `coll-${k + 1}`, srcs: items[k].map((id) => pathOf.get(id) as string), t: { kind: 'item' as const, name: String(s.label || s.name || ''), ...(s.style ? { style: s.style } : {}) } })),
  ]
  const slides: Slide[] = spec.map((s, i) => {
    // ключ знака — слайд (coll:cover / coll:<назва пункту>), а не фото: фото в сітці Іра тепер міняє (22.12).
    // Старі пости тримали знак за media_ids[i] — читаємо, якщо нового ключа ще нема
    const sw = slideWm(params, wmKeyOf(params, c, i, v.media_ids), i === 0, wm)
    const h = createHash('sha1').update(JSON.stringify([REV, 'coll2', platform, tag, sw, s.srcs, s.t])).digest('hex').slice(0, 16)
    return { id: s.id, i, src: s.srcs[0] ?? '', path: exportPath(planId, h), text: null, spec: null, look: null, wm: sw, coll: { srcs: s.srcs, t: s.t } }
  })
  const cover = c.cover.title ? { title: [String(c.cover.num || ''), c.cover.title].filter(Boolean).join(' ') } : null
  const now = Date.now()
  const coll: CollMeta[] = spec.map((s, i) => {
    const it = i ? slidesIn[i - 1] : null
    const live = Boolean(it?.search && now - Date.parse(it.search.at) < SEARCH_TTL_MS)
    const stale = Boolean(it?.search && !live)
    return {
      key: collKey(c, i), kind: i ? 'item' : 'cover', name: i ? String(it?.name ?? '') : String(c.cover.title ?? ''),
      text: i ? String(it?.label || it?.name || '') : String(c.cover.title ?? ''), sub: i ? '' : String(c.cover.sub ?? ''),
      font: (i ? it?.style?.font : c.cover.style?.font) ?? null, size: (i ? it?.style?.size : c.cover.style?.size) ?? null,
      cells: i ? items[i - 1] : coverId ? [coverId] : [], paths: s.srcs, wm: Boolean(slides[i].wm), searching: live,
      note: stale ? 'Агент не відповів — спробуй ще раз' : it?.note ?? null,
    }
  })
  return { planId, videos: new Map(), ids: slides.map((s) => s.id), text: String(v.text ?? ''), platform, versionNo, edits: {}, wm, wmStory: null, first: slides[0]?.id, slides, cover, style: 'classic', presets, storyNote: null, clean: false, coll }
}

// Усе потрібне для рендеру БЕЗ малювання: версія, фото, тексти на фото (кеш за media_id; Іра-текст агент не перебиває)
// ───────────── Пости без напису (Сет T1, брендбук v4 «Стрічка в Instagram») ─────────────
// «Текст на фото — максимум на 3 постах із 9 і ніколи на двох поруч; між постами з текстом — щонайменше 2 фото без тексту».
// Рішення (ритм 1 з 3, вибір Влада 20.12): якщо хоч один з 2 попередніх постів сітки Instagram з написом (або ще невідомо) → цей без напису.
// Лише нові пости (перша версія після CLEAN_FROM), лише сітка Instagram; підбірки, рілс і відео-обкладинки завжди з написом.
// Telegram і Threads не чіпаємо (там немає сітки). Іра повертає напис: чип «Без тексту ✕» на обкладинці або коментар «поверни напис».
const GRID = ['feed', 'feed_carousel', 'reel', 'reel_or_feed']
const CLEAN_FROM = process.env.TL_CLEAN_FROM || '2026-12-20T21:00:00Z'
type PlanRow = { platform: string; version_no: number | string | null; pillar: string | null; slot_type: string | null; scheduled_for: string | null; slot_time: string | null }

function hasCoverText(row: { pillar: string | null; slot_type: string | null; post_versions: { media_ids: string[] | null; render_params: Record<string, unknown> | null } | null }): boolean {
  if (row.pillar === 'collection' || row.pillar === 'video' || row.slot_type === 'reel') return true
  const rp = row.post_versions?.render_params
  const first = row.post_versions?.media_ids?.[0]
  if (!rp || !first) return true // пост ще не згенеровано — вважаємо, що з написом (обережно: краще зайвий пост без напису)
  const e = ((rp.photo_edits as Record<string, PhotoEdit> | undefined) ?? {})[first]
  const own = Boolean(((rp.photo_spec as Record<string, unknown> | undefined) ?? {})[first]) || e?.title !== undefined
  if (rp.clean === true && !keepsText(e) && !own) return false
  return e?.text !== 'off'
}

export async function decideClean(planId: string, pl: PlanRow, frozen: boolean, versionAt: string): Promise<boolean | undefined> {
  if (frozen || pl.platform !== 'instagram' || !GRID.includes(String(pl.slot_type)) || pl.slot_type === 'reel' || pl.pillar === 'collection' || pl.pillar === 'video') return undefined
  if (Number(pl.version_no) !== 1 || !pl.scheduled_for || !versionAt || Date.parse(versionAt) < Date.parse(CLEAN_FROM)) return undefined
  const d = pl.scheduled_for
  const t = pl.slot_time ?? '00:00:00'
  const r = await db().from('content_plan').select('pillar, slot_type, post_versions!content_plan_current_version_fk(media_ids, render_params)')
    .eq('platform', 'instagram').in('slot_type', GRID).not('review_status', 'in', '(skipped,backlog,missed)').neq('id', planId)
    .or(`scheduled_for.lt.${d},and(scheduled_for.eq.${d},slot_time.lt.${t})`)
    .order('scheduled_for', { ascending: false }).order('slot_time', { ascending: false, nullsFirst: false }).limit(2)
  if (r.error) throw r.error
  return ((r.data ?? []) as unknown as Parameters<typeof hasCoverText>[0][]).some(hasCoverText)
}

async function prepare(planId: string): Promise<Prepared> {
  const p = await db().from('content_plan').select('platform, version_no, current_version_id, hotel_id, pillar, approved_at, published_at, slot_type, scheduled_for, slot_time').eq('id', planId).maybeSingle()
  if (p.error) throw p.error
  if (!p.data?.current_version_id) throw new Error('у поста немає версії')
  const [v, presets] = await Promise.all([
    db().from('post_versions').select('id, text, media_ids, render_params, created_at').eq('id', p.data.current_version_id).maybeSingle(),
    loadPresets(),
  ])
  if (v.error) throw v.error
  const coll = asCollection((v.data?.render_params as Record<string, unknown> | null)?.collection)
  if (coll && v.data) return prepareCollection(planId, String(p.data.platform), Number(p.data.version_no), v.data as VersionRow, coll, presets)
  const ids = ((v.data?.media_ids as string[] | null) ?? []).slice(0, 10)
  const m = ids.length ? await db().from('media').select('media_id, storage_path, type, poster_path, proc_status, proc_error, dur').in('media_id', ids) : { data: [], error: null }
  if (m.error) throw m.error
  // Для фото — файл фото, для відео — постер (агент і зона тексту дивляться на кадр); відео без постера ще не готове
  const pathOf = new Map<string, string | null>()
  const videos = new Map<string, VideoMeta>()
  for (const x of (m.data ?? []) as { media_id: string; storage_path: string | null; type: string | null; poster_path: string | null; proc_status: string | null; proc_error: string | null; dur: number | string | null }[]) {
    if (x.type !== 'video') { pathOf.set(x.media_id, x.storage_path); continue }
    const ok = x.proc_status === 'ready' && Boolean(x.storage_path) && Boolean(x.poster_path)
    videos.set(x.media_id, { status: x.proc_status, error: x.proc_error, dur: x.dur == null ? null : Number(x.dur), poster: x.poster_path, file: x.storage_path })
    pathOf.set(x.media_id, ok ? x.poster_path : null)
  }

  const platform = String(p.data.platform)
  const text = String(v.data?.text ?? '')
  const params = (v.data?.render_params as Record<string, unknown>) ?? {}
  let edits = (params.photo_edits as Record<string, PhotoEdit> | undefined) ?? {}
  let specs = (params.photo_spec as Record<string, PhotoSpec> | undefined) ?? {}
  const withPath = ids.filter((id) => pathOf.get(id))
  const order = [...new Set(withPath)]
  const first = order[0]
  const rest = order.slice(1)
  // Будь-яка заміна фото на слайді (і з апки, і ботом / агентом фото в n8n): написи Іри, знак і підпис переходять на нове фото
  // (правка Іри 22.12). Заміна = на тій самій позиції старе фото зникло з поста, а нове ще не мало своїх правок
  const lastIds = typeof (params.photo_story as PhotoStory | undefined)?.media_key === 'string' ? (params.photo_story as PhotoStory).media_key.split(',').filter(Boolean) : []
  if (lastIds.length === order.length && v.data) {
    let moved = false
    order.forEach((nid, k) => {
      const oid = lastIds[k]
      if (!oid || oid === nid || order.includes(oid) || lastIds.includes(nid)) return
      if (carryInto(params, oid, nid)) moved = true
    })
    if (moved) {
      const r = await db().from('post_versions').update({ render_params: params }).eq('id', v.data.id)
      if (r.error) throw r.error
      edits = (params.photo_edits as Record<string, PhotoEdit> | undefined) ?? {}
      specs = (params.photo_spec as Record<string, PhotoSpec> | undefined) ?? {}
    }
  }
  // Слайд Іри (її текст, «без тексту» або спека з редактора) — «свій»: агент його не переписує й не перегенеровує ніколи
  const own = (id: string) => edits[id]?.title !== undefined || edits[id]?.text === 'off' || Boolean(specs[id])
  const fixedOf = (id: string): string | null => {
    const e = edits[id]
    const sp = specs[id]
    if (e?.text === 'off') return '(без тексту — Іра вимкнула)'
    if (sp) return sp.blocks.map((x) => x.text.trim()).filter(Boolean).join(' / ') || '(без тексту — Іра вимкнула)'
    if (e?.title !== undefined) return [e.kicker, e.title].filter(Boolean).join(' · ').trim() || '(без тексту — Іра вимкнула)'
    return null
  }
  // Шрифтова пара поста (сет 6): збережена → як є; нова → за рубрикою і запам'ятовуємо (пари не стрибають, якщо правила зміняться).
  // Пости, які Іра вже затвердила / виклала до сету 6, лишаються в старому вигляді
  const saved = params.visual_style
  const style: VisualStyle = saved === 'classic' || isStyle(saved) ? saved
    : p.data.approved_at || p.data.published_at ? 'classic' : pickStyle(p.data.pillar as string | null, Boolean(p.data.hotel_id))
  const frozen = Boolean(p.data.approved_at || p.data.published_at)
  // Пост без напису за брендбуком (ритм сітки): рішення один раз, зберігається поруч з visual_style, щоб не стрибало
  const cleanNew = params.clean === undefined && first && !videos.has(first) ? await decideClean(planId, p.data, frozen, String(v.data?.created_at ?? '')) : undefined
  const stylePatch: Record<string, unknown> = { ...(saved === style ? {} : { visual_style: style }), ...(cleanNew === undefined ? {} : { clean: cleanNew }) }
  const look = style === 'classic' ? null : presets[style]

  // Текст на фото = продовження тексту поста. Агент (WF-049, role=story) кличеться лише коли треба:
  //  · ще нема story для цієї версії / змінився склад чи порядок фото / слайд Іри став «агентським» (повернула текст агента);
  //  · текст поста змінився (нормалізований хеш) — зазвичай це робить edit_text одразу при збереженні, тож на рендері вже готово.
  // Затверджений / виложений пост не чіпаємо. n8n не відповів → лишаємо старі підписи + позначка stale (не мовчимо), повтор — лише на нову правку
  const key = order.join(',')
  const legacyCover = params.photo_text as { title?: string; kicker?: string; zone_hint?: string | null; media_id?: string } | undefined
  const legacyCaps = params.photo_captions as { media_key?: string; items?: ({ title: string; zone_hint: string | null } | null)[] } | undefined
  let story = params.photo_story as PhotoStory | undefined
  let storyPrev = params.photo_story_prev as PhotoStory | undefined
  if (first && text.trim()) {
    const forText = normHash(text)
    // Правка Іри 22.12 («додала фото — обкладинка змінилась на стару»): текст поста той самий, змінився лише склад фото →
    // підписи НЕ переписуємо. Обкладинка й підписи фото, що лишились, — як були; агент пише лише для нових слайдів
    // (решта йде йому як fixed, щоб тримав лінію). Повна перегенерація — лише коли змінився текст поста.
    const keep = !frozen && hasContent(story) && story!.for_text === forText
    const capOf = (id: string, k: number) => (k === 0 ? story?.cover?.title : story?.items?.[id]?.title)
    const missing = keep ? order.filter((id, k) => !own(id) && !capOf(id, k)) : []
    const keepNeed = keep && (story!.media_key !== key || order.some((id) => !own(id) && story!.fixed_ids?.includes(id)) || (missing.length > 0 && story!.filled_key !== key))
    const need = !keep && !frozen && !order.every(own) && (
      !story || story.media_key !== key
      || (story.for_text !== forText && story.failed_for !== forText)
      || order.some((id) => !own(id) && story!.fixed_ids?.includes(id)))
    if (keepNeed) {
      const old = story!
      const oldFirst = old.media_key.split(',')[0]
      // обкладинка лишається з тим самим написом; нове фото на обкладинці → місце тексту шукаємо заново (zone_hint з іншого кадру)
      let cover = old.cover ? { ...old.cover, ...(oldFirst === first ? {} : { zone_hint: null }) } : null
      const items: Record<string, Caption> = {}
      for (const id of rest) if (old.items?.[id]) items[id] = old.items[id]
      if (missing.length && story!.filled_key !== key) {
        const h = p.data.hotel_id ? await db().from('hotels').select('name, country').eq('hotel_id', p.data.hotel_id).maybeSingle() : null
        const post: PostInfo = { text, platform, hotel: h?.data ? [h.data.name, h.data.country].filter(Boolean).join(', ') : null }
        const fixedKeep = (id: string, k: number): string | null => {
          if (missing.includes(id)) return null
          const f = fixedOf(id)
          if (f) return f
          return k === 0 ? [cover?.kicker, cover?.title].filter(Boolean).join(' · ') || null : items[id]?.title ?? null
        }
        const got = await requestStory(post, order.map((id, k) => ({ id, path: pathOf.get(id)!, video: videos.has(id), fixed: fixedKeep(id, k) }))).catch(() => null)
        if (got) {
          if (!cover && got.cover) cover = got.cover
          for (const id of missing) if (got.items[id]) items[id] = got.items[id]
        }
      }
      story = { ...old, cover, items, media_key: key, fixed_ids: order.filter(own), filled_key: key }
      await saveStory(planId, v.data!.id as string, forText, { ...stylePatch, photo_story: story })
    } else if (need) {
      // Попередній варіант (для «повернути попередній»): поточна story, а для старих постів — їхні кешовані підписи
      let prev: PhotoStory | undefined = hasContent(story) ? { ...story } : undefined
      if (!prev && legacyCover?.title && legacyCover.media_id === first) {
        const items: Record<string, Caption> = {}
        rest.forEach((id, k) => { const c = legacyCaps?.media_key === rest.join(',') ? legacyCaps.items?.[k] : null; if (c?.title) items[id] = c })
        prev = { for_text: 'legacy', media_key: key, fixed_ids: [], cover: { title: legacyCover.title, kicker: legacyCover.kicker, zone_hint: legacyCover.zone_hint ?? null }, items, cover_cta: '', lint: [], attempts: 0, at: '' }
      }
      const h = p.data.hotel_id ? await db().from('hotels').select('name, country').eq('hotel_id', p.data.hotel_id).maybeSingle() : null
      const post: PostInfo = { text, platform, hotel: h?.data ? [h.data.name, h.data.country].filter(Boolean).join(', ') : null }
      const got = await requestStory(post, order.map((id) => ({ id, path: pathOf.get(id)!, video: videos.has(id), fixed: fixedOf(id) }))).catch(() => null)
      const patch: Record<string, unknown> = { ...stylePatch }
      if (got) {
        const textChanged = Boolean(prev && prev.for_text && prev.for_text !== 'legacy' && prev.for_text !== forText)
        story = { ...got, for_text: forText, media_key: key, fixed_ids: order.filter(own), at: new Date().toISOString(), ...(textChanged ? { updated: true } : {}) }
        if (prev) { storyPrev = { ...prev, stale: undefined, failed_for: undefined, updated: undefined, reverted: undefined }; patch.photo_story_prev = storyPrev }
        patch.photo_story = story
      } else {
        story = { ...(story ?? { for_text: '', media_key: key, fixed_ids: [], cover: null, items: {}, cover_cta: '', lint: [], attempts: 0, at: '' }), failed_for: forText, stale: true }
        patch.photo_story = story
      }
      await saveStory(planId, v.data!.id as string, forText, patch)
    } else if (Object.keys(stylePatch).length && v.data) {
      await db().from('post_versions').update({ render_params: { ...params, ...stylePatch } }).eq('id', v.data.id)
    }
  } else if (Object.keys(stylePatch).length && v.data) {
    await db().from('post_versions').update({ render_params: { ...params, ...stylePatch } }).eq('id', v.data.id)
  }
  // Тексти агента: story, якщо вона для цього складу фото; інакше (затверджені до story / відео ще не готове) — старий кеш
  // Підписи — за media_id, обкладинка — для поста: беремо story і при іншому складі фото (затверджений пост, агент не відповів),
  // щоб додане / прибране фото не стирало решту написів (правка Іри 22.12)
  const sUse = hasContent(story) ? story! : null
  const lcOk = !sUse && legacyCover?.title && legacyCover.media_id === first ? legacyCover : null
  const lcapsOk = !sUse && legacyCaps?.media_key === rest.join(',') ? legacyCaps : null
  const overlay: { title: string; kicker?: string; zone_hint?: string | null } | null = sUse ? sUse.cover : lcOk ? { title: lcOk.title!, kicker: lcOk.kicker, zone_hint: lcOk.zone_hint ?? null } : null
  const captionOf = (id: string): Caption | null => sUse ? sUse.items[id] ?? null : lcapsOk?.items?.[rest.indexOf(id)] ?? null
  // Без напису за брендбуком: усі слайди чисті (знак лишається), крім написів Іри; обкладинка «поверни напис» (on / top / bottom) повертає весь пост
  const clean = (params.clean ?? cleanNew) === true && !keepsText(edits[first ?? '']) && edits[first ?? '']?.title === undefined && !(first && specs[first])
  const storyNote: StoryNote | null = story && (story.stale || story.updated || story.reverted || story.lint?.length)
    ? { stale: Boolean(story.stale), updated: Boolean(story.updated), lint: story.lint ?? [], can_revert: Boolean(hasContent(storyPrev) && storyPrev.media_key === key && !frozen), reverted: Boolean(story.reverted), ...(clean ? { clean } : {}) }
    : clean ? { stale: false, updated: false, lint: [], can_revert: false, reverted: false, clean } : null
  const tag = await watermarkTag()
  const wm: WmKind | null = !tag ? null : postWm(params.wm)
  const wmStory: WmKind | null = !tag ? null : 'wm2'
  // Текст Іри на фото має пріоритет над текстом агента
  const textFor = (id: string): (PhotoText & { zone_hint?: string | null }) | null => {
    const e = edits[id] ?? {}
    if (clean && e.title === undefined && !keepsText(e)) return null
    if (id === first) {
      const title = e.title ?? overlay?.title
      return title ? { title, kicker: e.kicker !== undefined ? e.kicker || undefined : overlay?.kicker, zone_hint: overlay?.zone_hint ?? null } : null
    }
    const c = captionOf(id)
    const title = e.title ?? c?.title
    return title ? { title, small: true, zone_hint: c?.zone_hint ?? null } : null
  }
  const slides: Slide[] = []
  ids.forEach((id, i) => {
    const src = pathOf.get(id)
    if (!src) return
    const t = textFor(id)
    const spec = specs[id] ?? null
    const sl = spec ? null : look
    const swipe = SWIPE_HINT && order.length > 1 && id === first
    // Читабельність (Сет T1): лише текст агента на фото незатвердженого поста; написи Іри (спека) і відео не чіпаємо
    const legible = !frozen && Boolean(sl && t?.title) && !videos.has(id)
    const sw = slideWm(params, id, i === 0, wm) // обкладинка = перший слайд (як бачить апка: media_ids[0])
    const h = slideHash(platform, `${tag}|${sw ?? ''}`, { id, text: t, spec, look: sl, swipe, legible }, edits[id])
    const vm = videos.get(id)
    if (vm?.file) {
      // Ключ рендеру відео: той самий принцип, що кеш фото — змінила текст / знак / правки → новий ключ → воркер робить новий рендер
      const vplat = platform === 'telegram' ? 'telegram' : 'instagram'
      const key = createHash('sha1').update(`${REV}|video|${vplat}|${id}|${h}`).digest('hex')
      slides.push({ id, i, src, text: t, spec, look: sl, wm: sw, path: '', video: { file: vm.file, key, platform: vplat, params: { first: id === first, text: t, spec, edit: edits[id] ?? {}, wm: sw, look: sl, ...(swipe ? { swipe: true } : {}) } } })
      return
    }
    slides.push({ id, i, src, text: t, spec, look: sl, wm: sw, swipe, legible, path: exportPath(planId, h) })
  })
  const fs = first ? specs[first] : undefined
  const cover = !first || edits[first]?.text === 'off' || clean ? null
    : fs ? (() => { const t = fs.blocks.find((b) => b.role === 'title')?.text.trim(); return t ? { title: t, kicker: fs.blocks.find((b) => b.role === 'kicker')?.text.trim() || undefined } : null })()
      : textFor(first)
  return { planId, videos, ids, text, platform, versionNo: Number(p.data.version_no), edits, wm, wmStory, first, slides, cover, style, presets, storyNote, clean }
}

// Заміна фото на слайді («Інша фотка / Інше відео», своє фото / відео замість цього): написи Іри, знак і підпис агента
// переходять на нове фото — правка Іри 22.12 «при будь-яких змінах обкладинка й тексти лишаються». Кроп / обробка / яскравість —
// про конкретний кадр, їх не переносимо. Пишемо в ту саму (щойно створену) версію, без нової
const CARRY: (keyof PhotoEdit)[] = ['text', 'title', 'kicker', 'size', 'width', 'veil']
// Переносить у rp (на місці) правки старого фото на нове; true — щось перенесли. Нове фото вже має свої правки — не перезаписуємо
function carryInto(rp: Record<string, unknown>, oldId: string, newId: string): boolean {
  let changed = false
  const edits = (rp.photo_edits as Record<string, PhotoEdit> | undefined) ?? {}
  const moved = Object.fromEntries(Object.entries(edits[oldId] ?? {}).filter(([k]) => CARRY.includes(k as keyof PhotoEdit))) as PhotoEdit
  if (Object.keys(moved).length && !Object.keys(edits[newId] ?? {}).some((k) => CARRY.includes(k as keyof PhotoEdit))) { edits[newId] = { ...(edits[newId] ?? {}), ...moved }; rp.photo_edits = edits; changed = true }
  const specs = (rp.photo_spec as Record<string, PhotoSpec> | undefined) ?? {}
  if (specs[oldId] && !specs[newId]) { specs[newId] = specs[oldId]; rp.photo_spec = specs; changed = true }
  const wms = (rp.wm_slides as Record<string, boolean> | undefined) ?? {}
  if (typeof wms[oldId] === 'boolean' && wms[newId] === undefined) { wms[newId] = wms[oldId]; rp.wm_slides = wms; changed = true }
  const st = rp.photo_story as PhotoStory | undefined
  if (st?.items?.[oldId] && !st.items[newId]) { rp.photo_story = { ...st, items: { ...st.items, [newId]: { ...st.items[oldId], zone_hint: null } } }; changed = true }
  return changed
}
export async function carrySlide(versionId: string, oldId: string | null | undefined, newId: string | null | undefined): Promise<void> {
  if (!versionId || !oldId || !newId || oldId === newId) return
  const v = await db().from('post_versions').select('render_params').eq('id', versionId).maybeSingle()
  if (v.error) throw v.error
  const rp: Record<string, unknown> = (v.data?.render_params as Record<string, unknown> | null) ?? {}
  if (!carryInto(rp, oldId, newId)) return
  const r = await db().from('post_versions').update({ render_params: rp }).eq('id', versionId)
  if (r.error) throw r.error
}

// Рендерить фото поточної версії поста; готовий слайд лежить у Storage `exports/<plan>/<REV>_<хеш>.jpg` — незмінений слайд береться з кешу
// story — номер фото: лише воно, у форматі сторіз 9:16, без копії в Storage
export async function render(planId: string, story?: number, pre?: Prepared, withVideo = true): Promise<Rendered> {
  const pr = pre ?? (await prepare(planId))
  const vr = withVideo && story === undefined ? await videoRenders(pr) : new Map<string, RenderRow>()
  const files = await Promise.all(
    pr.slides.map(async (s): Promise<RenderedFile | null> => {
      if (s.video) {
        if (story !== undefined || !withVideo) return null
        const row = vr.get(s.video.key)
        if (row?.status !== 'done' || !row.out_path) return null
        const dl = await db().storage.from(BUCKET).download(row.out_path)
        if (dl.error) throw dl.error
        return { name: `travellab_${pr.platform}_${s.i + 1}.mp4`, buf: Buffer.from(await dl.data.arrayBuffer()), video: true }
      }
      if (s.coll) {
        // підбірка (сет K): сітка / обкладинка; у форматі сторіз її не віддаємо
        if (story !== undefined) return null
        const name = `travellab_${pr.platform}_${s.i + 1}.jpg`
        const hit = await db().storage.from(BUCKET).download(s.path)
        if (!hit.error) return { name, buf: Buffer.from(await hit.data.arrayBuffer()) }
        const bufs = await Promise.all(s.coll.srcs.map(async (src) => {
          const dl = await db().storage.from(BUCKET).download(src)
          if (dl.error) throw dl.error
          return Buffer.from(await dl.data.arrayBuffer())
        }))
        const out = await collectionFrame(bufs, s.coll.t, s.wm)
        const up = await db().storage.from(BUCKET).upload(s.path, out, { contentType: 'image/jpeg', upsert: true })
        if (up.error) throw up.error
        return { name, buf: out }
      }
      if (story !== undefined) {
        if (s.i !== story) return null
        const dl = await db().storage.from(BUCKET).download(s.src)
        if (dl.error) throw dl.error
        const out = await frame(Buffer.from(await dl.data.arrayBuffer()), 'story', s.text, s.text?.zone_hint, pr.edits[s.id], pr.wmStory, s.spec, s.look, false, { legible: s.legible })
        return { name: `travellab_story_${s.i + 1}.jpg`, buf: out }
      }
      const name = `travellab_${pr.platform}_${s.i + 1}.jpg`
      const hit = await db().storage.from(BUCKET).download(s.path)
      if (!hit.error) return { name, buf: Buffer.from(await hit.data.arrayBuffer()) }
      const dl = await db().storage.from(BUCKET).download(s.src)
      if (dl.error) throw dl.error
      let dropped = false
      const out = await frame(Buffer.from(await dl.data.arrayBuffer()), pr.platform, s.text, s.text?.zone_hint, pr.edits[s.id], s.wm, s.spec, s.look, s.swipe, { legible: s.legible, report: (r) => { dropped = r.dropped } })
      const up = await db().storage.from(BUCKET).upload(s.path, out, { contentType: 'image/jpeg', upsert: true })
      if (up.error) throw up.error
      // напис прибрано, бо не читався (Сет T1) → позначка поруч з файлом слайда: апка покаже Ірі примітку і без повторного рендеру
      if (dropped) {
        const mk = await db().storage.from(BUCKET).upload(dropMark(s.path), Buffer.from('1'), { contentType: 'text/plain', upsert: true })
        if (mk.error) throw mk.error
      }
      return { name, buf: out }
    }),
  )
  const photo_text = pr.cover ? [pr.cover.kicker, pr.cover.title].filter(Boolean).join(' · ').replace(/\s*\n\s*/g, ' ') : null
  const { pending, failed } = withVideo && story === undefined ? videoProgress(pr, vr) : { pending: 0, failed: null }
  return { text: pr.text, platform: pr.platform, files: files.filter((f) => f !== null), photo_text, pending, failed }
}

// ───────────── Відео-слайди: готові рендери (carousel_video_renders) ─────────────
type RenderRow = { key: string; status: string; out_path: string | null; poster_path: string | null; dur: number | string | null; error: string | null }
const RENDER_FAILED = 'Не вдалося накласти текст на відео — тапни «Спробувати ще» під відео'

// Кожному готовому відео-слайду — рядок рендеру: нема → створюємо в черзі воркера; є → лише оновлюємо last_seen_at
// (не перезаписуємо статус: upsert без ignoreDuplicates скинув би «done» назад у «queued»)
async function videoRenders(pr: Prepared): Promise<Map<string, RenderRow>> {
  const vs = [...new Map(pr.slides.filter((s) => s.video).map((s) => [s.video!.key, s])).values()]
  if (!vs.length) return new Map()
  const keys = vs.map((s) => s.video!.key)
  const up = await db().from('carousel_video_renders').upsert(
    vs.map((s) => ({ key: s.video!.key, plan_id: pr.planId, media_id: s.id, platform: s.video!.platform, params: s.video!.params })),
    { onConflict: 'key', ignoreDuplicates: true },
  )
  if (up.error) throw up.error
  const seen = await db().from('carousel_video_renders').update({ last_seen_at: new Date().toISOString() }).in('key', keys)
  if (seen.error) throw seen.error
  const r = await db().from('carousel_video_renders').select('key, status, out_path, poster_path, dur, error').in('key', keys)
  if (r.error) throw r.error
  return new Map(((r.data ?? []) as RenderRow[]).map((x) => [x.key, x]))
}

// Скільки відео ще не готові (prep або рендер) і чи є таке, що не вдалось
function videoProgress(pr: Prepared, vr: Map<string, RenderRow>): { pending: number; failed: string | null } {
  let pending = 0
  let failed: string | null = null
  for (const id of pr.ids) {
    const m = pr.videos.get(id)
    if (!m) continue
    const s = pr.slides.find((x) => x.id === id && x.video)
    if (!s?.video) {
      if (m.status === 'error') failed ??= m.error || 'Відео не вдалося обробити'
      else pending++
      continue
    }
    const row = vr.get(s.video.key)
    if (row?.status === 'done') continue
    if (row?.status === 'error') failed ??= RENDER_FAILED
    else pending++
  }
  return { pending, failed }
}

// Для автопублікації: чи всі відео поста готові. Пост без відео — одразу {pending:0}
export async function videoReady(planId: string): Promise<{ pending: number; failed: string | null }> {
  const p = await db().from('content_plan').select('current_version_id').eq('id', planId).maybeSingle()
  if (p.error) throw p.error
  if (!p.data?.current_version_id) return { pending: 0, failed: null }
  const v = await db().from('post_versions').select('media_ids').eq('id', p.data.current_version_id).maybeSingle()
  if (v.error) throw v.error
  const ids = ((v.data?.media_ids as string[] | null) ?? []).slice(0, 10)
  const m = ids.length ? await db().from('media').select('media_id', { count: 'exact', head: true }).in('media_id', ids).eq('type', 'video') : { count: 0, error: null }
  if (m.error) throw m.error
  if (!m.count) return { pending: 0, failed: null }
  const pr = await prepare(planId)
  return videoProgress(pr, await videoRenders(pr))
}

// Стан кожного відео-слайда для апки + підписані посилання на готовий mp4 / постер
export type PreviewSlide =
  | { kind: 'photo'; url: string | null }
  | { kind: 'video'; media_id: string; state: 'preparing' | 'rendering' | 'ready' | 'error'; poster_url: string | null; url: string | null; dur: number | null; error: string | null }

// Готовий вигляд поточної версії для апки: Іра одразу бачить фото так, як воно піде (рамка + обробка + текст).
// Перемальовуються лише слайди, чий хеш змінився
export async function previewUrls(planId: string): Promise<{ version_no: number; urls: (string | null)[]; slides: PreviewSlide[]; story: StoryNote | null; coll?: CollSlideView[] }> {
  const pr = await prepare(planId)
  const order = pr.ids
  const photos = pr.slides.filter((s) => !s.video)
  let signed: { path: string; signedUrl: string }[] = []
  if (photos.length) {
    const want = photos.map((s) => s.path)
    let r = await db().storage.from(BUCKET).createSignedUrls(want, 60 * 60)
    if (r.error) throw r.error
    if (r.data.some((x) => !x.signedUrl)) {
      await render(planId, undefined, pr, false)
      r = await db().storage.from(BUCKET).createSignedUrls(want, 60 * 60)
      if (r.error) throw r.error
    }
    signed = r.data as typeof signed
  }
  const bySlide = new Map(photos.map((s, k) => [s.i, signed[k]?.signedUrl ?? null]))
  // слайди, де напис прибрано, бо не читався (позначки *.drop від render())
  const checked = photos.filter((s) => s.legible)
  let dropped: number[] = []
  if (checked.length) {
    const ls = await db().storage.from(BUCKET).list(`exports/${planId}`, { limit: 1000 }) // search у Storage — пошук за початком імені, тож фільтруємо самі
    if (ls.error) throw ls.error
    const marks = new Set((ls.data ?? []).filter((f) => f.name.endsWith('.drop')).map((f) => `exports/${planId}/${f.name}`))
    dropped = checked.filter((s) => marks.has(dropMark(s.path))).map((s) => s.i)
  }

  const vr = await videoRenders(pr)
  const vpaths = [...new Set([...vr.values()].flatMap((x) => (x.status === 'done' ? [x.out_path, x.poster_path] : [])).concat([...pr.videos.values()].map((m) => m.poster)).filter(Boolean) as string[])]
  const vs = vpaths.length ? await db().storage.from(BUCKET).createSignedUrls(vpaths, 60 * 60) : { data: [], error: null }
  if (vs.error) throw vs.error
  const vurl = new Map((vs.data ?? []).map((x) => [x.path, x.signedUrl]))

  const slides: PreviewSlide[] = order.map((id, i) => {
    const m = pr.videos.get(id)
    if (!m) return { kind: 'photo', url: bySlide.get(i) ?? null }
    const s = pr.slides.find((x) => x.i === i && x.video)
    const rawPoster = m.poster ? vurl.get(m.poster) ?? null : null
    if (!s?.video) return m.status === 'error'
      ? { kind: 'video', media_id: id, state: 'error', poster_url: rawPoster, url: null, dur: m.dur, error: m.error || 'Відео не вдалося обробити' }
      : { kind: 'video', media_id: id, state: 'preparing', poster_url: null, url: null, dur: m.dur, error: null }
    const row = vr.get(s.video.key)
    if (row?.status === 'done' && row.out_path) return { kind: 'video', media_id: id, state: 'ready', poster_url: row.poster_path ? vurl.get(row.poster_path) ?? rawPoster : rawPoster, url: vurl.get(row.out_path) ?? null, dur: row.dur == null ? m.dur : Number(row.dur), error: null }
    if (row?.status === 'error') return { kind: 'video', media_id: id, state: 'error', poster_url: rawPoster, url: null, dur: m.dur, error: RENDER_FAILED }
    return { kind: 'video', media_id: id, state: 'rendering', poster_url: rawPoster, url: null, dur: m.dur, error: null }
  })
  const story: StoryNote | null = dropped.length ? { ...(pr.storyNote ?? { stale: false, updated: false, lint: [], can_revert: false, reverted: false }), dropped } : pr.storyNote
  const urls = slides.map((x) => (x.kind === 'photo' ? x.url : x.state === 'ready' ? x.poster_url : null))
  if (!pr.coll) return { version_no: pr.versionNo, urls, slides, story }
  // Підбірка: що стоїть у кожній клітинці сітки (мініатюри під слайдом — тапнути клітинку, «Інша фотка» / «+ Свої фото» в неї)
  const cp = [...new Set(pr.coll.flatMap((x) => x.paths))]
  const cs = cp.length ? await db().storage.from(BUCKET).createSignedUrls(cp, 60 * 60) : { data: [], error: null }
  if (cs.error) throw cs.error
  const curl = new Map((cs.data ?? []).map((x) => [x.path, x.signedUrl]))
  const coll: CollSlideView[] = pr.coll.map(({ paths, cells, ...x }) => ({ ...x, cells: cells.map((id, k) => ({ media_id: id, url: curl.get(paths[k]) ?? null })) }))
  return { version_no: pr.versionNo, urls, slides, story, coll }
}

// Правка тексту поста збережена (api/review.ts edit_text): оновлюємо текст агента на фото тут і тепер, а не на кожному рендері.
// Той самий prepare(): він сам пропускає, якщо нормалізований хеш тексту не змінився, і не чіпає затверджений / виложений пост.
// retry — Іра зберегла текст ще раз, а n8n минулого разу не відповів: знімаємо мітку збою й пробуємо знову
export async function refreshPhotoStory(planId: string, retry = true): Promise<StoryNote | null> {
  if (retry) {
    const p = await db().from('content_plan').select('current_version_id').eq('id', planId).maybeSingle()
    const v = p.data?.current_version_id ? await db().from('post_versions').select('id, render_params').eq('id', p.data.current_version_id).maybeSingle() : null
    const rp = (v?.data?.render_params as Record<string, unknown> | null) ?? null
    const st = rp?.photo_story as PhotoStory | undefined
    if (v?.data && st?.failed_for) {
      const { failed_for: _f, ...clean } = st
      await db().from('post_versions').update({ render_params: { ...rp, photo_story: clean } }).eq('id', v.data.id)
    }
  }
  return (await prepare(planId)).storyNote
}

// «Повернути попередній» / «Повернути оновлений»: міняє місцями photo_story ↔ photo_story_prev. Повертає нові render_params або null
export function swapPhotoStory(params: Record<string, unknown>, text: string): Record<string, unknown> | null {
  const cur = params.photo_story as PhotoStory | undefined
  const prev = params.photo_story_prev as PhotoStory | undefined
  if (!hasContent(prev)) return null
  // Прив'язуємо до поточного тексту поста: інакше prepare побачив би чужий for_text і одразу перегенерував би (Іра обрала цей варіант)
  const back = !cur?.reverted // зараз показано оновлений → вертаємо попередній; зараз попередній → вертаємо оновлений
  const pinned: PhotoStory = { ...prev, for_text: normHash(text), stale: undefined, failed_for: undefined, updated: back ? undefined : true, reverted: back ? true : undefined }
  return { ...params, photo_story: pinned, ...(cur ? { photo_story_prev: { ...cur, reverted: undefined, updated: undefined, stale: undefined, failed_for: undefined } } : {}) }
}

// «Спробувати ще» для відео: prep (media) або рендер → знову в чергу воркера
export async function retryVideo(planId: string, mediaId: string): Promise<boolean> {
  const m = await db().from('media').select('media_id, type, proc_status').eq('media_id', mediaId).maybeSingle()
  if (m.error) throw m.error
  if (m.data?.type !== 'video') return false
  if (m.data.proc_status === 'error') {
    const u = await db().from('media').update({ proc_status: 'queued', proc_attempts: 0, proc_error: null, proc_locked_at: null }).eq('media_id', mediaId).eq('proc_status', 'error').select('media_id')
    if (u.error) throw u.error
    return Boolean(u.data?.length)
  }
  const u = await db().from('carousel_video_renders').update({ status: 'queued', attempts: 0, error: null, locked_at: null }).eq('plan_id', planId).eq('media_id', mediaId).eq('status', 'error').select('key')
  if (u.error) throw u.error
  return Boolean(u.data?.length)
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// **жирний** з тексту агента → HTML Telegram (у чаті Іра скопіює вже з форматуванням)
export const toHtml = (text: string) => esc(text).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')

async function tg(method: string, body: FormData | object) {
  const token = process.env.TELEGRAM_BOT_TOKEN
  const isForm = body instanceof FormData
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: isForm ? undefined : { 'content-type': 'application/json' },
    body: isForm ? body : JSON.stringify(body),
  })
  const j = (await r.json()) as { ok: boolean; description?: string }
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description ?? r.status}`)
}

// Надсилає в чат бота текст поста + фото й відео файлами (без стиснення Telegram) — звідти Іра зберігає в галерею / копіює текст.
// Відео ще не готове → нічого не шлемо (інакше прийде половина каруселі): 'wait'; відео не вдалось → 'failed' із зрозумілим текстом
export async function sendToChat(planId: string, chatId: number): Promise<{ status: 'wait'; pending: number } | { status: 'failed'; error: string } | { status: 'sent'; photos: number; videos: number; photo_text: string | null }> {
  const r = await render(planId)
  if (r.failed) return { status: 'failed', error: r.failed }
  if (r.pending) return { status: 'wait', pending: r.pending }
  const files = r.files
  const mime = (x: RenderedFile) => (x.video ? 'video/mp4' : 'image/jpeg')
  if (r.text.trim()) await tg('sendMessage', { chat_id: chatId, text: toHtml(r.text).slice(0, 4096), parse_mode: 'HTML' })
  if (files.length === 1) {
    const f = new FormData()
    f.append('chat_id', String(chatId))
    f.append('document', new Blob([new Uint8Array(files[0].buf)], { type: mime(files[0]) }), files[0].name)
    await tg('sendDocument', f)
  } else if (files.length > 1) {
    const f = new FormData()
    f.append('chat_id', String(chatId))
    f.append('media', JSON.stringify(files.map((x, i) => ({ type: 'document', media: `attach://f${i}` }))))
    files.forEach((x, i) => f.append(`f${i}`, new Blob([new Uint8Array(x.buf)], { type: mime(x) }), x.name))
    await tg('sendMediaGroup', f)
  }
  const videos = files.filter((x) => x.video).length
  return { status: 'sent', photos: files.length - videos, videos, photo_text: r.photo_text }
}

// Сторіз 9:16 з фото №slide у чат бота — файлом, як і пост (без стиснення Telegram)
export async function sendStory(planId: string, chatId: number, slide: number) {
  const r = await render(planId, slide)
  const file = r.files[0]
  if (!file) return { photos: 0 }
  const f = new FormData()
  f.append('chat_id', String(chatId))
  f.append('document', new Blob([new Uint8Array(file.buf)], { type: 'image/jpeg' }), file.name)
  await tg('sendDocument', f)
  return { photos: 1 }
}

// ───────────── Редактор тексту на фото (сет 5) ─────────────

export type { PhotoSpec } from './overlay.js'
const SPEC_TEXT_MAX = 140
const PREVIEW_W = 540

// Спека з апки → чиста (межі, типи) або null. source ставить сервер: зберегла Іра → 'ira'
export function cleanSpec(raw: unknown): PhotoSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const num = (v: unknown, lo: number, hi: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 10000) / 10000)) : null
  }
  const x = num(r.x, 0, 1), y = num(r.y, 0, 1), w = num(r.w, 0.3, 1)
  if (x === null || y === null || w === null || !Array.isArray(r.blocks)) return null
  const veil = r.veil === null || r.veil === undefined ? null : num(r.veil, 0, 0.85)
  const blocks: SpecBlock[] = []
  for (const b of r.blocks.slice(0, 3) as Record<string, unknown>[]) {
    if (!b || typeof b !== 'object') return null
    const role = b.role === 'kicker' ? 'kicker' : b.role === 'title' ? 'title' : null
    const font = typeof b.font === 'string' && b.font in FONT ? (b.font as SpecBlock['font']) : null
    const size = num(b.size, 0.012, 0.2), lh = num(b.lh, 0.8, 2)
    if (!role || !font || size === null || lh === null || typeof b.text !== 'string') return null
    const text = b.text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, SPEC_TEXT_MAX)
    const n = wordCount(text)
    const gold = [...new Set((Array.isArray(b.gold) ? b.gold : []).map(Number).filter((g) => Number.isInteger(g) && g >= 0 && g < n))].sort((p, q) => p - q).slice(0, 6)
    blocks.push({ role, text, font, size, lh, gold, cap: b.cap === 'upper' ? 'upper' : b.cap === 'hand' && role === 'title' ? 'hand' : null })
  }
  return { v: 1, x, y, w, veil, color: r.color === 'dark' ? 'dark' : 'light', blocks, source: 'ira' }
}

// Теплий інстанс Vercel: Іра тягає текст — прев'ю щоразу на тому самому кадрі. Тримаємо кілька останніх кадрів (≈4 МБ кожен)
const baseCache = new Map<string, Promise<Base>>()
function baseFor(path: string, platform: string, edit: PhotoEdit, video = false): Promise<Base> {
  const key = [path, platform, edit.crop ?? '', edit.look ?? '', video ? 'v' : ''].join('|')
  let hit = baseCache.get(key)
  if (!hit) {
    hit = (async () => {
      const dl = await db().storage.from(BUCKET).download(path)
      if (dl.error) throw dl.error
      return base(Buffer.from(await dl.data.arrayBuffer()), platform, edit, video)
    })()
    hit.catch(() => baseCache.delete(key))
    baseCache.set(key, hit)
    while (baseCache.size > 4) baseCache.delete(baseCache.keys().next().value!)
  }
  return hit
}

// Легкий контекст одного фото поста (без агента): платформа, шлях, правки, знак, спека
async function slideCtx(planId: string, mediaId: string) {
  const p = await db().from('content_plan').select('platform, current_version_id').eq('id', planId).maybeSingle()
  if (p.error) throw p.error
  if (!p.data?.current_version_id) return null
  const v = await db().from('post_versions').select('media_ids, render_params').eq('id', p.data.current_version_id).maybeSingle()
  if (v.error) throw v.error
  if (!((v.data?.media_ids as string[] | null) ?? []).includes(mediaId)) return null
  const [m, tag] = await Promise.all([db().from('media').select('storage_path, type, poster_path').eq('media_id', mediaId).maybeSingle(), watermarkTag()])
  if (m.error) throw m.error
  const video = m.data?.type === 'video'
  // Для відео редактор малює на постері (кадр ~1 с), так само, як воркер накладає текст
  const path = (video ? m.data?.poster_path : m.data?.storage_path) as string | null
  if (!path) return null
  const params = (v.data?.render_params as Record<string, unknown>) ?? {}
  const saved = ((params.photo_edits as Record<string, PhotoEdit> | undefined) ?? {})[mediaId] ?? {}
  // Відео: кроп лише за гравітацією (центр, якщо Іра не обрала) і без «тону» — як у воркері, щоб прев'ю = готовий кліп
  const edit: PhotoEdit = video ? { ...saved, crop: saved.crop ?? 'centre', look: 'none' } : saved
  const swipe = SWIPE_HINT && ((v.data?.media_ids as string[] | null) ?? []).slice(0, 10).length > 1 && (v.data?.media_ids as string[])[0] === mediaId
  return { swipe, platform: String(p.data.platform), path, video, edit, wm: tag ? slideWm(params, mediaId, (v.data?.media_ids as string[])[0] === mediaId, postWm(params.wm)) : null, spec: ((params.photo_spec as Record<string, PhotoSpec> | undefined) ?? {})[mediaId] ?? null }
}

const small = async (jpg: Buffer) => `data:image/jpeg;base64,${(await sharp(jpg).resize(PREVIEW_W).jpeg({ quality: 82 }).toBuffer()).toString('base64')}`

// Те, що зараз на фото, як спека: збережена Ірою — як є; інакше з тексту агента / старих правок (той самий вигляд, що файл зараз)
async function deriveSpec(pr: Prepared, mediaId: string, b: Base, edit: PhotoEdit): Promise<PhotoSpec> {
  const s = pr.slides.find((x) => x.id === mediaId)
  if (s?.spec) return s.spec
  const t = edit.text === 'off' ? null : s?.text ?? null
  if (s?.look && t?.title) {
    // на файлі — варіант після перевірки читабельності (колір / вуаль / місце); прибраний напис Іра в редакторі бачить як був
    if (s.legible) { const a = await legibleAgent(b, t, t.zone_hint, edit, s.look); if (!a.dropped) return a.spec }
    return (await agentSpec(b, t, t.zone_hint, edit, s.look)).spec
  }
  return specFromAgent(b, t, edit, mediaId === pr.first)
}

// Текст агента шрифтовою парою поста (сет 6) → спека + готовий шар. Розміщення як у старого тексту агента:
// спокійна зона (без людей) зверху або знизу, край блоку — 8% від верху / 7% від низу; правки-чипи (розмір, поля) теж діють.
// Рукописна літера — лише на обкладинці (правило Іри: рукопис тільки для коротких слів на обкладинці)
export async function agentSpec(b: Base, t: PhotoText, hint: string | null | undefined, edit: PhotoEdit, look: Preset): Promise<{ spec: PhotoSpec; layer: Buffer | null; zone: Zone }> {
  const zone = await calmZone(await sharp(b.crop, { raw: { width: b.iw, height: b.ih, channels: 3 } }).png().toBuffer(), edit.text === 'top' || edit.text === 'bottom' ? edit.text : hint)
  const mul = edit.size === 'bigger' ? 1.2 : edit.size === 'smaller' ? 0.85 : 1
  const r4 = (v: number) => Math.round(v * 10000) / 10000
  const L = t.small ? look.caption : look.title
  const blocks: SpecBlock[] = []
  if (!t.small && look.kicker && t.kicker) blocks.push({ role: 'kicker', text: t.kicker, font: look.kicker.font, size: look.kicker.size, lh: look.kicker.lh, gold: [], cap: look.kicker.cap === 'upper' ? 'upper' : null })
  blocks.push({
    role: 'title', text: t.title, font: L.font, size: r4(L.size * (!t.small && t.title.length > 34 ? 0.853 : 1) * mul), lh: L.lh, gold: [],
    cap: L.cap === 'upper' ? 'upper' : L.cap === 'hand' && !t.small ? 'hand' : null,
  })
  const side = edit.width === 'wide' ? 0.035 : edit.width === 'narrow' ? 0.18 : 0.09
  const spec: PhotoSpec = { v: 1, x: 0.5, y: zone.zone === 'top' ? 0.2 : 0.8, w: r4(1 - 2 * side), veil: null, color: zone.text, blocks, source: 'ai' }
  const ih = b.h - 2 * b.pad - 2 * b.inset
  let layer = await specLayer(b.w, b.h, spec, b.pad, b.inset)
  const r = layer ? await rows(layer, b.w, b.h) : null
  if (layer && r) {
    // Край блоку на тому ж місці, що старий текст агента (textLayer: paddingTop 8% / paddingBottom 7% висоти без рамки)
    const target = zone.zone === 'top' ? b.pad + b.inset + (b.h - 2 * b.pad) * 0.08 - r.y0 : b.h - b.pad - b.inset - (b.h - 2 * b.pad) * 0.07 - r.y1
    spec.y = Math.min(0.97, Math.max(0.03, r4(spec.y + target / ih)))
    layer = await specLayer(b.w, b.h, spec, b.pad, b.inset)
  }
  return { spec, layer, zone }
}

// ───────────── Читабельність тексту агента (Сет T1, 20.12.2026) ─────────────
// Бал (server/legible.ts) < LEGIBLE_MIN → по черзі, перший крок, що пройшов, — рішення:
//   темний текст → світлий (за брендбуком текст на фото кремовий на затемненні) → світлий + темна вуаль → сильніша біла вуаль;
//   світлий текст → сильніша вуаль → темний;
//   далі інше місце (верх / низ) з тими ж варіантами → більший розмір → без напису (примітка Ірі під фото).
// Шукаємо на кадрі вдвічі меншому (бали збігаються з повним), фінал — один повний рендер.
// Іра сказала «поверни напис» / обрала місце (text: on | top | bottom) — напис не прибираємо, беремо найкращий варіант; «Текст вгору / вниз» фіксує місце.
// Текст, який Іра написала сама (photo_spec), сюди не потрапляє — його не чіпаємо.
type Force = { zone?: 'top' | 'bottom'; color?: 'light' | 'dark'; veil?: number; bigger?: boolean }
export type LegibleOut = { step: string | null; dropped: boolean; score: number | null }
type AgentPick = { spec: PhotoSpec; layer: Buffer | null; zone: Zone; veil: number | null } & LegibleOut
const STRONG = { light: 0.62, dark: 0.8 } as const
export const keepsText = (e: PhotoEdit | undefined) => e?.text === 'on' || e?.text === 'top' || e?.text === 'bottom'

async function half(b: Base): Promise<Base> {
  const w = Math.round(b.w / 2), h = Math.round(b.h / 2), pad = Math.round(b.pad / 2)
  const iw = w - 2 * pad, ih = h - 2 * pad
  const crop = await sharp(b.crop, { raw: { width: b.iw, height: b.ih, channels: 3 } }).resize(iw, ih, { fit: 'fill' }).raw().toBuffer()
  return { w, h, pad, inset: Math.round(b.inset / 2), iw, ih, crop }
}

async function agentForced(b: Base, t: PhotoText, hint: string | null | undefined, edit: PhotoEdit, look: Preset, f: Force) {
  const a = await agentSpec(b, t, f.zone ?? hint, f.bigger ? { ...edit, size: 'bigger' } : edit, look)
  const veil = f.veil ?? null
  if (!f.color || f.color === a.zone.text) return { ...a, spec: veil === null ? a.spec : { ...a.spec, veil }, veil }
  const spec: PhotoSpec = { ...a.spec, color: f.color, ...(veil === null ? {} : { veil }) }
  return { spec, layer: await specLayer(b.w, b.h, spec, b.pad, b.inset), zone: { ...a.zone, text: f.color }, veil }
}

function ladder(zone: 'top' | 'bottom', color: 'light' | 'dark', zoneFixed: boolean, canBigger: boolean): { step: string; f: Force }[] {
  const c2: 'light' | 'dark' = color === 'light' ? 'dark' : 'light'
  const z2: 'top' | 'bottom' = zone === 'top' ? 'bottom' : 'top'
  const L: { step: string; f: Force }[] = color === 'dark'
    ? [{ step: 'світлий текст', f: { color: c2 } }, { step: 'світлий текст + вуаль', f: { color: c2, veil: STRONG[c2] } }, { step: 'біла вуаль', f: { veil: STRONG[color] } }]
    : [{ step: 'сильніша вуаль', f: { veil: STRONG[color] } }, { step: 'темний текст', f: { color: c2 } }]
  if (!zoneFixed) L.push(
    { step: 'інше місце', f: { zone: z2 } },
    { step: 'інше місце + колір', f: { zone: z2, color: c2 } },
    { step: 'інше місце + вуаль', f: { zone: z2, veil: STRONG[color] } },
    { step: 'інше місце + колір + вуаль', f: { zone: z2, color: c2, veil: STRONG[c2] } },
  )
  if (canBigger) for (const z of zoneFixed ? [zone] : [zone, z2]) for (const c of [color, c2] as const) L.push({ step: 'більший розмір', f: { zone: z, color: c, veil: STRONG[c], bigger: true } })
  return L
}

export async function legibleAgent(b: Base, t: PhotoText, hint: string | null | undefined, edit: PhotoEdit, look: Preset): Promise<AgentPick> {
  const hb = await half(b)
  const tone = edit.look !== 'none'
  const score = async (f: Force) => {
    const p = await agentForced(hb, t, hint, edit, look, f)
    if (!p.layer) return { p, s: null }
    const band = await textBand(p.layer, hb.w, hb.h, hb.pad)
    const toned = softVeil(hb.crop, hb.iw, hb.ih, p.zone, undefined, undefined, band, tone, p.veil !== null ? { bright: edit.bright, free: { strength: p.veil } } : { veil: edit.veil, bright: edit.bright })
    const l = await legibility(toned, hb.iw, hb.ih, p.layer, hb.pad, p.zone.text === 'dark' ? GRAPH : CREAM)
    // товстіші штрихи краще тримаються на строкатому фоні — невеликий бонус кроку «більший розмір»
    return { p, s: l ? Math.round(l.score * (f.bigger ? 1.15 : 1) * 100) / 100 : null }
  }
  const full = async (f: Force, r: LegibleOut): Promise<AgentPick> => ({ ...(await agentForced(b, t, hint, edit, look, f)), ...r })
  const s0 = await score({})
  if (s0.s === null || s0.s >= LEGIBLE_MIN) return full({}, { step: null, dropped: false, score: s0.s })
  let best: { f: Force; s: number; step: string } = { f: {}, s: s0.s, step: 'як було' }
  for (const c of ladder(s0.p.zone.zone, s0.p.zone.text, edit.text === 'top' || edit.text === 'bottom', edit.size !== 'bigger')) {
    const r = await score(c.f)
    if (r.s === null) continue
    if (r.s >= LEGIBLE_MIN) return full(c.f, { step: c.step, dropped: false, score: r.s })
    if (r.s > best.s) best = { f: c.f, s: r.s, step: c.step }
  }
  if (keepsText(edit)) return full(best.f, { step: best.step, dropped: false, score: best.s })
  return full({}, { step: null, dropped: true, score: s0.s })
}

// Текст агента (+ старі правки фото) → спека з тим самим виглядом
export async function specFromAgent(b: Base, t: (PhotoText & { zone_hint?: string | null }) | null, edit: PhotoEdit, first: boolean): Promise<PhotoSpec> {
  const zone = await calmZone(await sharp(b.crop, { raw: { width: b.iw, height: b.ih, channels: 3 } }).png().toBuffer(), edit.text === 'top' || edit.text === 'bottom' ? edit.text : t?.zone_hint)
  const mul = edit.size === 'bigger' ? 1.2 : edit.size === 'smaller' ? 0.85 : 1
  const title = t?.title ?? ''
  // Вигляд — пресет «Готель» з гайду Іри (Playfair 400 + Montserrat); підпис фото 2–10 — Montserrat
  const H = PRESETS.hotel
  const L = t?.small ? H.caption : H.title
  const blocks: SpecBlock[] = [
    ...(first || t?.kicker ? [{ role: 'kicker' as const, text: t?.kicker ?? '', font: H.kicker!.font, size: H.kicker!.size, lh: H.kicker!.lh, gold: [], cap: 'upper' as const }] : []),
    { role: 'title', text: title, font: L.font, size: Math.round(L.size * (!t?.small && title.length > 34 ? 0.853 : 1) * mul * 10000) / 10000, lh: L.lh, gold: [], cap: null },
  ]
  const side = edit.width === 'wide' ? 0.035 : edit.width === 'narrow' ? 0.18 : 0.09
  const spec: PhotoSpec = { v: 1, x: 0.5, y: zone.zone === 'top' ? 0.18 : 0.82, w: Math.round((1 - 2 * side) * 1000) / 1000, veil: null, color: zone.text, blocks, source: 'ai' }
  if (!t?.title) return spec
  // Центр блоку = центр тексту агента на файлі зараз: міряємо обидва шари й зсуваємо спеку на різницю
  const [old, mine] = await Promise.all([textLayer(b.w, b.h, t, zone, b.pad, b.inset, { size: edit.size, width: edit.width }), specLayer(b.w, b.h, spec, b.pad, b.inset)])
  const [ro, rm] = await Promise.all([rows(old, b.w, b.h), mine ? rows(mine, b.w, b.h) : null])
  if (ro && rm) spec.y = Math.min(0.97, Math.max(0.03, Math.round((spec.y + ((ro.y0 + ro.y1) - (rm.y0 + rm.y1)) / 2 / (b.ih - 2 * b.inset)) * 10000) / 10000))
  return spec
}

// Прев'ю для редактора (нічого не зберігає): той самий рендер, що файл у чаті, зменшений до 540 px.
// Без spec — поточна спека фото (+ чистий кадр bg для миттєвого DOM-прев'ю і розміри кадру)
// Відкриття редактора (withBg) — ще й шрифтова пара поста і пресети (сет 6: чипи «Готель / Думка / Мінімал», «Запам'ятати для всіх»)
export async function photoPreview(planId: string, mediaId: string, raw: unknown, withBg: boolean) {
  const c = await slideCtx(planId, mediaId)
  if (!c) return null
  const b = await baseFor(c.path, c.platform, c.edit, c.video)
  const derive = raw === undefined || raw === null
  const pr = derive || withBg ? await prepare(planId) : null
  const spec = derive ? await deriveSpec(pr!, mediaId, b, c.edit) : cleanSpec(raw)
  if (!spec) return null
  const styles = withBg && pr ? {
    style: pr.style,
    presets: pr.presets,
    custom: STYLE_KEYS.filter((k) => JSON.stringify(pr.presets[k]) !== JSON.stringify(PRESETS[k])),
  } : {}
  const [jpg, bg] = await Promise.all([
    compose(b, null, null, { ...c.edit, text: undefined }, c.wm, spec, null, c.swipe).then(small),
    withBg ? compose(b, null, null, { ...c.edit, text: 'off' }, null, null).then(small) : null,
  ])
  return { jpg, ...(bg ? { bg } : {}), spec, frame: { w: b.w, h: b.h, pad: b.pad, inset: b.inset }, saved: c.spec !== null, ...styles }
}
