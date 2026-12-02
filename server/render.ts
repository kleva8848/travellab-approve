import { createHash } from 'node:crypto'
import sharp, { type OverlayOptions } from 'sharp'
import { db, getSettings } from './http.js'
import { calmZone, softVeil, type Band, type Zone } from './look.js'
import { specLayer, textLayer, type PhotoSpec, type PhotoText, type SpecBlock } from './overlay.js'
import { isStyle, loadPresets, pickStyle, PRESETS, STYLE_KEYS, type Preset, type StyleKey, type VisualStyle } from './presets.js'
import { FONT, wordCount } from './typo.js'
import { addWatermark, watermarkTag, type WmKind } from './watermark.js'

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
// Версія оформлення в назві файлу: змінили вигляд (r2 — підписи на кожному фото каруселі; r3 — вуаль під текстом за яскравістю; r4 — без розриву «2–4» і висячих «у», «на»; r5 — Cormorant замість Prata) → старі готові фото не беремо з кешу
const REV = 'r6'

// Ручні правки Іри до конкретного фото (чипи під фото) — render_params.photo_edits[media_id]
export type PhotoEdit = { text?: 'off' | 'top' | 'bottom'; look?: 'none'; crop?: 'centre' | 'north' | 'south'; title?: string; kicker?: string; veil?: 'more' | 'less'; bright?: 'up' | 'down'; size?: 'bigger' | 'smaller'; width?: 'wide' | 'narrow' }
// Знак на фото поста — вибір Іри на весь пост (render_params.wm). Дефолт — горизонтальний wm1:
// рукописний wm3 Іра 19.10 назвала громіздким. 'off' — без знака
export type PostWm = 'wm1' | 'wm3' | 'off'
export const POST_WM: PostWm[] = ['wm1', 'wm3', 'off']
const postWm = (v: unknown): WmKind | null => (v === 'off' ? null : v === 'wm3' ? 'wm3' : 'wm1')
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
export async function frame(src: Buffer, platform: string, text?: PhotoText | null, hint?: string | null, edit: PhotoEdit = {}, wm: WmKind | null = null, spec?: PhotoSpec | null, look?: Preset | null): Promise<Buffer> {
  return compose(await base(src, platform, edit), text, hint, edit, wm, spec, look)
}

export async function compose(b: Base, text: PhotoText | null | undefined, hint: string | null | undefined, edit: PhotoEdit, wm: WmKind | null, spec?: PhotoSpec | null, look?: Preset | null): Promise<Buffer> {
  const { w, h, pad, inset, iw, ih, crop } = b
  if (edit.text === 'off') { text = null; spec = null }
  if (edit.text === 'top' || edit.text === 'bottom') hint = edit.text
  let zone: Zone | null
  let toned: Buffer
  let layer: Buffer | null
  if (spec) {
    layer = await specLayer(w, h, spec, pad, inset)
    zone = layer ? { zone: spec.y < 0.5 ? 'top' : 'bottom', text: spec.color, source: 'hint' } : null
    toned = softVeil(crop, iw, ih, zone, undefined, undefined, layer ? await textBand(layer, w, h, pad) : null, edit.look !== 'none', { bright: edit.bright, free: { strength: spec.veil } })
  } else if (look && text?.title) {
    // Текст агента шрифтовою парою поста: той самий шар, що в редакторі Іри; вуаль — як у старого тексту агента (від краю)
    const a = await agentSpec(b, text, hint, edit, look)
    layer = a.layer
    zone = a.zone
    toned = softVeil(crop, iw, ih, zone, undefined, undefined, layer ? await textBand(layer, w, h, pad) : null, edit.look !== 'none', { veil: edit.veil, bright: edit.bright })
  } else {
    zone = text?.title ? await calmZone(await sharp(crop, { raw: { width: iw, height: ih, channels: 3 } }).png().toBuffer(), hint) : null
    // Текст рендеримо першим: його рядки = смуга, яку вуаль має накрити повністю
    layer = zone && text ? await textLayer(w, h, text, zone, pad, inset, { size: edit.size, width: edit.width }) : null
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
    zone = layer ? { zone: spec.y < 0.5 ? 'top' : 'bottom', text: spec.color, source: 'hint' } : null
    band = layer ? await textBand(layer, w, h, pad) : null
    adj = { bright: edit.bright, free: { strength: spec.veil } }
  } else if (params.look && text?.title) {
    const a = await agentSpec(b, text, hint, edit, params.look)
    layer = a.layer
    zone = a.zone
    band = layer ? await textBand(layer, w, h, pad) : null
    adj = { veil: edit.veil, bright: edit.bright }
  } else {
    zone = text?.title ? await calmZone(await sharp(crop, { raw: { width: iw, height: ih, channels: 3 } }).png().toBuffer(), hint) : null
    layer = zone && text ? await textLayer(w, h, text, zone, pad, inset, { size: edit.size, width: edit.width }) : null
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

type Overlay = PhotoText & { zone_hint?: string | null; for_text: string; media_id: string }
type Caption = { title: string; zone_hint: string | null }
type Captions = { for_text: string; media_key: string; items: (Caption | null)[] }

// Виклик n8n «Photo text». null — n8n не налаштований / не відповів (фото все одно підуть: м'яко + рамка)
async function photoHook(body: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown> | null> {
  const secret = process.env.N8N_WEBHOOK_SECRET
  const s = await getSettings(['n8n_webhook_base'])
  const base = typeof s.n8n_webhook_base === 'string' ? s.n8n_webhook_base.replace(/\/$/, '') : ''
  if (!base || !secret) return null
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetch(`${base}/travellab-photo-text`, {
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

// Заголовок на перше фото (обкладинка): {kicker, title, zone}
async function coverText(post: PostInfo, mediaId: string, storagePath: string, forText: string): Promise<Overlay | null> {
  const j = await photoHook({ role: 'cover', ...post, image_url: await sign(storagePath) }, 15000)
  const title = String(j?.title ?? '').trim()
  if (!title) return null
  return { title, kicker: String(j?.kicker ?? '').trim() || undefined, zone_hint: (j?.zone as string | null) ?? null, for_text: forText, media_id: mediaId }
}

// Підписи на фото 2–10 каруселі — одним запитом, щоб агент бачив усю карусель і не повторювався
async function captionTexts(post: PostInfo, slides: { id: string; path: string }[], forText: string, key: string): Promise<Captions | null> {
  const urls = await Promise.all(slides.map((x) => sign(x.path)))
  const j = await photoHook({ role: 'captions', ...post, image_urls: urls }, 25000)
  const list = Array.isArray(j?.captions) ? (j!.captions as { title?: string; zone?: string | null }[]) : null
  if (!list?.length) return null
  const items = slides.map((_, i) => {
    const title = String(list[i]?.title ?? '').trim()
    return title ? { title, zone_hint: list[i]?.zone ?? null } : null
  })
  return { for_text: forText, media_key: key, items }
}

export type RenderedFile = { name: string; buf: Buffer; video?: boolean }
// pending — відео-слайди, які ще не готові (prep / накладання тексту); failed — перше зрозуміле повідомлення, якщо відео не вдалось
type Rendered = { text: string; platform: string; files: RenderedFile[]; photo_text: string | null; pending: number; failed: string | null }
// Відео-слайд (SQL 028): src = постер (по ньому рахуємо зону тексту), file = нормалізований mp4, key = ключ готового рендеру
type SlideVideo = { file: string; key: string; platform: 'instagram' | 'telegram'; params: VideoSlideParams & { first: boolean } }
type Slide = { id: string; i: number; src: string; path: string; text: (PhotoText & { zone_hint?: string | null }) | null; spec: PhotoSpec | null; look: Preset | null; video?: SlideVideo }
type VideoMeta = { status: string | null; error: string | null; dur: number | null; poster: string | null; file: string | null }
type Prepared = { planId: string; videos: Map<string, VideoMeta>; ids: string[]; text: string; platform: string; versionNo: number; edits: Record<string, PhotoEdit>; wm: WmKind | null; wmStory: WmKind | null; first: string | undefined; slides: Slide[]; cover: (PhotoText & { zone_hint?: string | null }) | null; style: VisualStyle; presets: Record<StyleKey, Preset> }

// Кеш експорту по слайду: ім'я файлу = хеш (фото + текст на ньому + правки + знак + платформа). Одна правка перемальовує лише свій слайд,
// а не всі 10; правка тексту поста не чіпає фото (текст на фото не залежить від тексту поста)
// Спека Іри (photo_spec) — у хеші лише якщо є: старі слайди без неї зберігають свої імена файлів (кеш не злітає).
// Шрифтова пара (сет 6) — теж лише якщо є: classic-слайди лишають свої файли; «Запам'ятати для всіх» перемальовує пости цього стилю
const slideHash = (platform: string, tag: string, s: { id: string; text: unknown; spec?: PhotoSpec | null; look?: Preset | null }, edit: PhotoEdit | undefined) =>
  createHash('sha1').update(JSON.stringify(s.spec ? [REV, platform, tag, s.id, s.spec, edit ?? null] : s.look ? [REV, platform, tag, s.id, s.text, edit ?? null, s.look] : [REV, platform, tag, s.id, s.text, edit ?? null])).digest('hex').slice(0, 16)
const exportPath = (planId: string, hash: string) => `exports/${planId}/${REV}_${hash}.jpg`

// Усе потрібне для рендеру БЕЗ малювання: версія, фото, тексти на фото (кеш за media_id; Іра-текст агент не перебиває)
async function prepare(planId: string): Promise<Prepared> {
  const p = await db().from('content_plan').select('platform, version_no, current_version_id, hotel_id, pillar, approved_at, published_at').eq('id', planId).maybeSingle()
  if (p.error) throw p.error
  if (!p.data?.current_version_id) throw new Error('у поста немає версії')
  const [v, presets] = await Promise.all([
    db().from('post_versions').select('id, text, media_ids, render_params').eq('id', p.data.current_version_id).maybeSingle(),
    loadPresets(),
  ])
  if (v.error) throw v.error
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
  const edits = (params.photo_edits as Record<string, PhotoEdit> | undefined) ?? {}
  const specs = (params.photo_spec as Record<string, PhotoSpec> | undefined) ?? {}
  const withPath = ids.filter((id) => pathOf.get(id))
  const first = withPath[0]
  const rest = [...new Set(withPath.slice(1))]
  // Текст на фото прив'язаний до фото (media_id), а не до тексту поста: правка тексту поста заголовок на фото не міняє.
  // Якщо на слайді є текст Іри (або вона його вимкнула) — агента (WF-049) для цього слайда не кличемо
  // Спека Іри з редактора (source 'ira') — теж «свій» текст: агент цей слайд не перегенеровує ніколи
  const own = (id: string) => edits[id]?.title !== undefined || edits[id]?.text === 'off' || Boolean(specs[id])
  // Шрифтова пара поста (сет 6): збережена → як є; нова → за рубрикою і запам'ятовуємо (пари не стрибають, якщо правила зміняться).
  // Пости, які Іра вже затвердила / виклала до сету 6, лишаються в старому вигляді
  const saved = params.visual_style
  const style: VisualStyle = saved === 'classic' || isStyle(saved) ? saved
    : p.data.approved_at || p.data.published_at ? 'classic' : pickStyle(p.data.pillar as string | null, Boolean(p.data.hotel_id))
  const stylePatch: Record<string, unknown> = saved === style ? {} : { visual_style: style }
  const look = style === 'classic' ? null : presets[style]
  let overlay: Overlay | null = null
  let captions: Captions | null = null
  if (first && text.trim()) {
    const h = p.data.hotel_id ? await db().from('hotels').select('name, country').eq('hotel_id', p.data.hotel_id).maybeSingle() : null
    const post: PostInfo = { text, platform, hotel: h?.data ? [h.data.name, h.data.country].filter(Boolean).join(', ') : null }
    const key = rest.join(',')
    const forText = createHash('sha1').update(text).digest('hex').slice(0, 12)
    const cachedCover = params.photo_text as Overlay | undefined
    const cachedCaps = params.photo_captions as Captions | undefined
    const coverOk = Boolean(cachedCover?.title && cachedCover.media_id === first)
    const needCover = !coverOk && !own(first)
    const needCaps = rest.length > 0 && !(cachedCaps?.media_key === key) && !rest.every(own)
    const [cover, caps] = await Promise.all([
      needCover ? coverText(post, first, pathOf.get(first)!, forText).catch(() => null) : coverOk ? cachedCover! : null,
      needCaps ? captionTexts(post, rest.map((id) => ({ id, path: pathOf.get(id)! })), forText, key).catch(() => null) : cachedCaps?.media_key === key ? cachedCaps : null,
    ])
    overlay = cover
    captions = rest.length ? caps : null
    const patch: Record<string, unknown> = { ...stylePatch }
    if (needCover && cover) patch.photo_text = cover
    if (needCaps && caps) patch.photo_captions = caps
    if (Object.keys(patch).length) await db().from('post_versions').update({ render_params: { ...params, ...patch } }).eq('id', v.data!.id)
  } else if (Object.keys(stylePatch).length && v.data) {
    await db().from('post_versions').update({ render_params: { ...params, ...stylePatch } }).eq('id', v.data.id)
  }
  const tag = await watermarkTag()
  const wm: WmKind | null = !tag ? null : postWm(params.wm)
  const wmStory: WmKind | null = !tag ? null : 'wm2'
  // Текст Іри на фото має пріоритет над текстом агента
  const textFor = (id: string): (PhotoText & { zone_hint?: string | null }) | null => {
    const e = edits[id] ?? {}
    if (id === first) {
      const title = e.title ?? overlay?.title
      return title ? { title, kicker: e.kicker !== undefined ? e.kicker || undefined : overlay?.kicker, zone_hint: overlay?.zone_hint ?? null } : null
    }
    const c = captions?.items[rest.indexOf(id)]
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
    const h = slideHash(platform, `${tag}|${wm ?? ''}`, { id, text: t, spec, look: sl }, edits[id])
    const vm = videos.get(id)
    if (vm?.file) {
      // Ключ рендеру відео: той самий принцип, що кеш фото — змінила текст / знак / правки → новий ключ → воркер робить новий рендер
      const vplat = platform === 'telegram' ? 'telegram' : 'instagram'
      const key = createHash('sha1').update(`${REV}|video|${vplat}|${id}|${h}`).digest('hex')
      slides.push({ id, i, src, text: t, spec, look: sl, path: '', video: { file: vm.file, key, platform: vplat, params: { first: id === first, text: t, spec, edit: edits[id] ?? {}, wm, look: sl } } })
      return
    }
    slides.push({ id, i, src, text: t, spec, look: sl, path: exportPath(planId, h) })
  })
  const fs = first ? specs[first] : undefined
  const cover = !first || edits[first]?.text === 'off' ? null
    : fs ? (() => { const t = fs.blocks.find((b) => b.role === 'title')?.text.trim(); return t ? { title: t, kicker: fs.blocks.find((b) => b.role === 'kicker')?.text.trim() || undefined } : null })()
      : textFor(first)
  return { planId, videos, ids, text, platform, versionNo: Number(p.data.version_no), edits, wm, wmStory, first, slides, cover, style, presets }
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
      if (story !== undefined) {
        if (s.i !== story) return null
        const dl = await db().storage.from(BUCKET).download(s.src)
        if (dl.error) throw dl.error
        const out = await frame(Buffer.from(await dl.data.arrayBuffer()), 'story', s.text, s.text?.zone_hint, pr.edits[s.id], pr.wmStory, s.spec, s.look)
        return { name: `travellab_story_${s.i + 1}.jpg`, buf: out }
      }
      const name = `travellab_${pr.platform}_${s.i + 1}.jpg`
      const hit = await db().storage.from(BUCKET).download(s.path)
      if (!hit.error) return { name, buf: Buffer.from(await hit.data.arrayBuffer()) }
      const dl = await db().storage.from(BUCKET).download(s.src)
      if (dl.error) throw dl.error
      const out = await frame(Buffer.from(await dl.data.arrayBuffer()), pr.platform, s.text, s.text?.zone_hint, pr.edits[s.id], pr.wm, s.spec, s.look)
      const up = await db().storage.from(BUCKET).upload(s.path, out, { contentType: 'image/jpeg', upsert: true })
      if (up.error) throw up.error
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
export async function previewUrls(planId: string): Promise<{ version_no: number; urls: (string | null)[]; slides: PreviewSlide[] }> {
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
  return { version_no: pr.versionNo, urls: slides.map((x) => (x.kind === 'photo' ? x.url : x.state === 'ready' ? x.poster_url : null)), slides }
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
  return { platform: String(p.data.platform), path, video, edit, wm: tag ? postWm(params.wm) : null, spec: ((params.photo_spec as Record<string, PhotoSpec> | undefined) ?? {})[mediaId] ?? null }
}

const small = async (jpg: Buffer) => `data:image/jpeg;base64,${(await sharp(jpg).resize(PREVIEW_W).jpeg({ quality: 82 }).toBuffer()).toString('base64')}`

// Те, що зараз на фото, як спека: збережена Ірою — як є; інакше з тексту агента / старих правок (той самий вигляд, що файл зараз)
async function deriveSpec(pr: Prepared, mediaId: string, b: Base, edit: PhotoEdit): Promise<PhotoSpec> {
  const s = pr.slides.find((x) => x.id === mediaId)
  if (s?.spec) return s.spec
  const t = edit.text === 'off' ? null : s?.text ?? null
  if (s?.look && t?.title) return (await agentSpec(b, t, t.zone_hint, edit, s.look)).spec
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

// Текст агента (+ старі правки фото) → спека з тим самим виглядом
export async function specFromAgent(b: Base, t: (PhotoText & { zone_hint?: string | null }) | null, edit: PhotoEdit, first: boolean): Promise<PhotoSpec> {
  const zone = await calmZone(await sharp(b.crop, { raw: { width: b.iw, height: b.ih, channels: 3 } }).png().toBuffer(), edit.text === 'top' || edit.text === 'bottom' ? edit.text : t?.zone_hint)
  const mul = edit.size === 'bigger' ? 1.2 : edit.size === 'smaller' ? 0.85 : 1
  const title = t?.title ?? ''
  const blocks: SpecBlock[] = [
    ...(first || t?.kicker ? [{ role: 'kicker' as const, text: t?.kicker ?? '', font: 'tenor' as const, size: 0.026, lh: 1.3, gold: [], cap: 'upper' as const }] : []),
    { role: 'title', text: title, font: 'cormorant', size: Math.round((t?.small ? 0.05 : title.length > 34 ? 0.058 : 0.068) * 1.1 * mul * 10000) / 10000, lh: 1.18, gold: [], cap: null },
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
    compose(b, null, null, { ...c.edit, text: undefined }, c.wm, spec).then(small),
    withBg ? compose(b, null, null, { ...c.edit, text: 'off' }, null, null).then(small) : null,
  ])
  return { jpg, ...(bg ? { bg } : {}), spec, frame: { w: b.w, h: b.h, pad: b.pad, inset: b.inset }, saved: c.spec !== null, ...styles }
}
