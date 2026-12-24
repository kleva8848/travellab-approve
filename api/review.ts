import type { VercelRequest, VercelResponse } from '@vercel/node'
import { db, fail, requireUser } from '../server/http.js'
import { insertOwnMedia, insertOwnVideo, isUploadPath, uploadExists, uploadSize, uploadUrl } from '../server/media.js'
import { cleanSpec, photoPreview, POST_WM, previewUrls, carrySlide, refreshPhotoStory, retryVideo, sendStory, sendToChat, swapPhotoStory, wmDefaultOn, type PhotoEdit, type PhotoSpec, type PostWm } from '../server/render.js'
import { isStyle, resetPreset, savePreset } from '../server/presets.js'
import { inquiryCounts, notifyN8n, openQuestions } from '../server/review.js'
import { getSettings } from '../server/http.js'
import { DATE_RE, kyivNow, scheduleIfNeeded, TIME_RE } from '../server/schedule.js'
import { failSchema } from '../server/schema.js'
import { photoTitles } from '../server/video.js'
import { editCollection, type CollOp } from '../server/coll_edit.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_COMMENT = 2000
const MAX_TEXT = 5000

type Body = {
  action?: 'approve' | 'comment' | 'restore' | 'unapprove' | 'swap_photo' | 'upload_url' | 'add_photo' | 'send_to_chat' | 'edit_text' | 'publish' | 'unpublish' | 'preview' | 'reschedule' | 'skip' | 'unskip' | 'unmiss' | 'golden' | 'photo_edit' | 'send_story' | 'answer_data' | 'inquiry' | 'watermark' | 'photo_preview' | 'photo_spec' | 'photo_ideas' | 'style_pref' | 'add_video' | 'remove_slide' | 'video_retry' | 'story_revert' | 'coll_edit'
  id?: string
  expected_version_no?: number
  text?: string
  photo?: string
  chips_text?: string[]
  chips_photo?: string[]
  version_id?: string
  slide_idx?: number
  sub?: string
  font?: string | null
  size?: string | null
  path?: string
  items?: { path?: string; width?: number; height?: number; dur?: number; mime?: string; size?: number }[]
  kind?: 'photo' | 'video'
  ext?: string
  mode?: 'replace' | 'add'
  width?: number
  height?: number
  date?: string
  time?: string
  on?: boolean
  media_id?: string
  edit?: Record<string, unknown>
  wm?: string
  reason?: string
  answers?: { id?: string; answer?: string }[]
  spec?: unknown
  bg?: boolean
  style?: string
  preset?: unknown
  op?: string
  cell?: number | null
}

const MAX_ANSWER = 1000
const MAX_PHOTO_TEXT = 140
// Чипи під фото: кожне поле — значення або null (= прибрати правку, як вирішив агент)
function parseEdit(raw: Record<string, unknown>): Record<string, string | null> | null {
  const out: Record<string, string | null> = {}
  const allowed: Record<string, string[] | 'text'> = { text: ['off', 'on', 'top', 'bottom'], look: ['none'], crop: ['centre', 'north', 'south'], title: 'text', kicker: 'text', veil: ['more', 'less'], bright: ['up', 'down'], size: ['bigger', 'smaller'], width: ['wide', 'narrow'] }
  for (const [k, v] of Object.entries(raw)) {
    const rule = allowed[k]
    if (!rule) return null
    if (v === null) out[k] = null
    else if (rule === 'text') {
      if (typeof v !== 'string') return null
      out[k] = v.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_PHOTO_TEXT)
    } else if (typeof v === 'string' && rule.includes(v)) out[k] = v
    else return null
  }
  return Object.keys(out).length ? out : null
}

// Дії Іри над постом. expected_version_no — захист від подвійного тапу і застарілого екрана (409 → апка перечитує пост)
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return void res.status(405).json({ error: 'POST only' })
  const user = requireUser(req, res)
  if (!user) return
  const b = (req.body ?? {}) as Body
  if (!b.id || !UUID.test(b.id)) return void res.status(400).json({ error: 'bad id' })
  const expected = Number(b.expected_version_no)
  const conflict = () => res.status(409).json({ error: 'conflict' })

  try {
    // Підбірка (правки Іри 22.12): фото міняються в клітинках сітки — coll_edit. Старі дії зі слайдами працюють з media_ids,
    // а в підбірці слайди — це render_params.collection (media_ids не збігаються зі слайдами) → для підбірки їх не виконуємо
    if (b.action === 'coll_edit') {
      const slide = Number(b.slide_idx)
      const cell = b.cell === null || b.cell === undefined ? null : Number(b.cell)
      if (!Number.isInteger(slide) || slide < 0 || slide > 9) return void res.status(400).json({ error: 'bad slide_idx' })
      if (cell !== null && (!Number.isInteger(cell) || cell < 0 || cell > 3)) return void res.status(400).json({ error: 'bad cell' })
      let op: CollOp
      if (b.op === 'swap') op = { op: 'swap', slide, cell }
      else if (b.op === 'remove_cell' && cell !== null) op = { op: 'remove_cell', slide, cell }
      else if (b.op === 'remove_item') op = { op: 'remove_item', slide }
      else if (b.op === 'wm' && typeof b.on === 'boolean') op = { op: 'wm', slide, on: b.on }
      else if (b.op === 'text') {
        const str = (x: unknown) => (typeof x === 'string' ? x : undefined)
        const font = b.font === null ? null : typeof b.font === 'string' && ['playfair', 'playfair-bold', 'montserrat'].includes(b.font) ? (b.font as 'playfair' | 'playfair-bold' | 'montserrat') : undefined
        const size = b.size === null || b.size === 'md' ? null : b.size === 'sm' || b.size === 'lg' ? (b.size as 'sm' | 'lg') : undefined
        op = { op: 'text', slide, text: str(b.text), sub: str(b.sub), font, size }
      }
      else if (b.op === 'own') {
        const items = (Array.isArray(b.items) ? b.items : []).slice(0, 4)
        if (!items.length || items.some((i) => !isUploadPath(String(b.id), String(i.path ?? '')))) return void res.status(400).json({ error: 'bad path' })
        if (!(await Promise.all(items.map((i) => uploadExists(String(i.path))))).every(Boolean)) return void res.status(400).json({ error: 'файл не завантажився' })
        const dim = (x: unknown) => (Number.isInteger(x) && (x as number) > 0 && (x as number) < 20000 ? (x as number) : null)
        op = { op: 'own', slide, cell, items: items.map((i) => ({ path: String(i.path), width: dim(i.width), height: dim(i.height) })) }
      } else return void res.status(400).json({ error: 'bad op' })
      const r = await editCollection(b.id, expected, op)
      if (!r.ok) return r.conflict ? void conflict() : void res.status(400).json({ error: r.error ?? 'не вийшло' })
      return void res.json(r)
    }
    if (b.action === 'swap_photo' || b.action === 'remove_slide' || b.action === 'add_photo' || b.action === 'add_video' || b.action === 'photo_edit' || b.action === 'photo_spec' || (b.action === 'watermark' && typeof b.media_id === 'string')) {
      const cp = await db().from('content_plan').select('pillar').eq('id', b.id).maybeSingle()
      if (cp.error) throw cp.error
      if (cp.data?.pillar === 'collection') return void res.status(400).json({ error: 'У підбірці фото міняються прямо на слайді — онови апку' })
    }

    if (b.action === 'approve') {
      const r = await db()
        .from('content_plan')
        .update({ review_status: 'approved', approved_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .eq('version_no', expected)
        .in('review_status', ['ready_for_review', 'changes_requested', 'needs_data'])
        .select('id, review_status, version_no')
      if (r.error) throw r.error
      if (!r.data?.length) return void conflict()
      // Фото затвердженого поста — «використані», щоб підбір наступного разу брав інші
      await db().rpc('tl_mark_media_used', { p_plan_id: b.id })
      // Одразу в календар: найближчий вільний день платформи (якщо дати ще нема)
      const slot = await scheduleIfNeeded(b.id).catch(() => null)
      return void res.json({ ok: true, plan: { ...r.data[0], ...(slot ?? {}) } })
    }

    // Іра міняє дату / час публікації в календарі
    if (b.action === 'reschedule') {
      const date = String(b.date ?? '')
      const time = String(b.time ?? '')
      if (!DATE_RE.test(date) || Number.isNaN(Date.parse(date))) return void res.status(400).json({ error: 'bad date' })
      if (!TIME_RE.test(time)) return void res.status(400).json({ error: 'bad time' })
      const r = await db()
        .from('content_plan')
        .update({ scheduled_for: date, slot_time: time, updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .is('published_at', null)
        .select('id, scheduled_for, slot_time')
      if (r.error) throw r.error
      return r.data?.length ? void res.json({ ok: true, plan: r.data[0] }) : void conflict()
    }

    if (b.action === 'swap_photo') {
      const slide = Number(b.slide_idx)
      if (!Number.isInteger(slide) || slide < 0 || slide > 9) return void res.status(400).json({ error: 'bad slide_idx' })
      // Слайд — відео → «Інше відео» (інший кліп цього готелю), інакше «Інша фотка»
      const cur = await db().from('content_plan').select('current_version_id').eq('id', b.id).maybeSingle()
      if (cur.error) throw cur.error
      const ids = cur.data?.current_version_id ? await db().from('post_versions').select('media_ids').eq('id', cur.data.current_version_id).maybeSingle() : null
      const mid = ((ids?.data?.media_ids as string[] | null) ?? [])[slide]
      const isVideo = mid ? (await db().from('media').select('type').eq('media_id', mid).maybeSingle()).data?.type === 'video' : false
      const r = isVideo
        ? await db().rpc('tl_attach_video', { p_plan_id: b.id, p_expected_version_no: expected, p_slide: slide })
        : await db().rpc('tl_attach_photos', { p_plan_id: b.id, p_expected_version_no: expected, p_slide: slide })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      const nv = r.data as { id?: string; media_ids?: string[] } | null
      const swapped = Boolean(nv?.id)
      // написи й знак цього слайда переходять на нове фото (правка Іри 22.12)
      if (swapped) await carrySlide(nv!.id!, mid, nv!.media_ids?.[slide])
      return void res.json({ ok: true, swapped })
    }

    // Готовий вигляд фото (рамка + обробка + текст) — апка показує його замість сирого фото
    if (b.action === 'preview') {
      return void res.json({ ok: true, ...(await previewUrls(b.id)) })
    }

    // «Спробувати ще» під відео, яке не вдалось (prep або накладання тексту) — знову в чергу воркера
    if (b.action === 'video_retry') {
      const mid = String(b.media_id ?? '')
      if (!mid) return void res.status(400).json({ error: 'bad media_id' })
      return void res.json({ ok: true, retried: await retryVideo(b.id, mid) })
    }

    // Прибрати слайд (фото чи відео) → нова версія; останній слайд не прибирається
    if (b.action === 'remove_slide') {
      const slide = Number(b.slide_idx)
      if (!Number.isInteger(slide) || slide < 0 || slide > 9) return void res.status(400).json({ error: 'bad slide_idx' })
      const r = await db().rpc('tl_remove_slide', { p_plan_id: b.id, p_expected_version_no: expected, p_slide: slide })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      return void res.json({ ok: true, removed: Boolean(r.data && (r.data as { id?: string }).id) })
    }

    // Готовий пост у чат бота: текст + фото з білою рамкою файлами — звідти Іра публікує
    if (b.action === 'send_to_chat') {
      const r = await sendToChat(b.id, user.id)
      if (r.status === 'wait') return void res.json({ ok: false, wait: true })
      if (r.status === 'failed') return void res.json({ ok: false, wait: false, error: r.error })
      return void res.json({ ok: true, photos: r.photos, videos: r.videos, photo_text: r.photo_text })
    }

    // Сторіз 9:16 з поточного фото — файлом у чат бота
    if (b.action === 'send_story') {
      const slide = Number(b.slide_idx)
      if (!Number.isInteger(slide) || slide < 0 || slide > 9) return void res.status(400).json({ error: 'bad slide_idx' })
      return void res.json({ ok: true, ...(await sendStory(b.id, user.id, slide)) })
    }

    // Іра сама виправила текст — нова версія як є, без агента (позначка ira_edit — для навчання, фаза 7)
    if (b.action === 'edit_text') {
      const text = (b.text ?? '').replace(/\r\n/g, '\n').trim()
      if (!text) return void res.status(400).json({ error: 'порожній текст' })
      if (text.length > MAX_TEXT) return void res.status(400).json({ error: 'задовгий текст' })
      const p = await db().from('content_plan').select('review_status, version_no, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data || p.data.version_no !== expected || p.data.published_at || p.data.review_status === 'regenerating') return void conflict()
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id, p_text: text, p_trigger: 'manual', p_expected_version_no: expected,
        p_prompt_version: 'ira_edit', p_review_status: p.data.review_status,
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      // Текст на фото = продовження тексту поста: агент оновлює підписи під нову правку (пропуск, якщо змінились лише пробіли/розділові;
      // затверджений пост не чіпає). n8n не відповів → тут не падаємо: текст збережено, у відповіді stale — апка покаже позначку
      let story = null
      try { story = await refreshPhotoStory(b.id) } catch { story = null }
      return void res.json({ ok: true, story })
    }

    // «Повернути попередній» текст агента на фото (і назад «оновлений»): міняє photo_story ↔ photo_story_prev, нова версія з тим самим текстом
    if (b.action === 'story_revert') {
      const p = await db().from('content_plan').select('review_status, version_no, current_version_id, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data?.current_version_id || p.data.version_no !== expected || p.data.published_at || p.data.review_status === 'regenerating') return void conflict()
      const v = await db().from('post_versions').select('text, render_params').eq('id', p.data.current_version_id).maybeSingle()
      if (v.error) throw v.error
      const next = swapPhotoStory((v.data?.render_params as Record<string, unknown> | null) ?? {}, String(v.data?.text ?? ''))
      if (!next) return void res.status(400).json({ error: 'немає попереднього варіанта' })
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id, p_text: null, p_trigger: 'photo_edit', p_expected_version_no: expected,
        p_render_params: next, p_prompt_version: 'photo_story', p_review_status: p.data.review_status,
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      return void res.json({ ok: true })
    }

    // Правка конкретного фото (без тексту / текст вгору-вниз / без обробки / інший кроп / свій текст на фото) —
    // нова версія з тим самим текстом поста, лише render_params.photo_edits; агент не задіяний, фото перемальовується одразу
    if (b.action === 'photo_edit') {
      const mid = String(b.media_id ?? '')
      const patch = parseEdit(b.edit ?? {})
      if (!mid || !patch) return void res.status(400).json({ error: 'bad edit' })
      const p = await db().from('content_plan').select('review_status, version_no, current_version_id, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data?.current_version_id || p.data.version_no !== expected || p.data.published_at || p.data.review_status === 'regenerating') return void conflict()
      const v = await db().from('post_versions').select('media_ids, render_params').eq('id', p.data.current_version_id).maybeSingle()
      if (v.error) throw v.error
      if (!((v.data?.media_ids as string[] | null) ?? []).includes(mid)) return void res.status(400).json({ error: 'фото не з цього поста' })
      const params = (v.data?.render_params as Record<string, unknown> | null) ?? {}
      const edits = { ...((params.photo_edits as Record<string, PhotoEdit> | undefined) ?? {}) }
      const next: Record<string, unknown> = { ...(edits[mid] ?? {}) }
      for (const [k, val] of Object.entries(patch)) if (val === null) delete next[k]; else next[k] = val
      if (Object.keys(next).length) edits[mid] = next as PhotoEdit
      else delete edits[mid]
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id, p_text: null, p_trigger: 'photo_edit', p_expected_version_no: expected,
        p_render_params: { ...params, photo_edits: edits }, p_prompt_version: 'photo_look', p_review_status: p.data.review_status,
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      return void res.json({ ok: true })
    }

    // Редактор тексту на фото (сет 5). photo_preview — нічого не зберігає: той самий рендер, що файл у чаті, 540 px;
    // без spec — поточна спека фото (збережена Ірою або з тексту агента) + чистий кадр bg для миттєвого DOM-прев'ю
    if (b.action === 'photo_preview') {
      const r = await photoPreview(b.id, String(b.media_id ?? ''), b.spec, b.bg === true)
      return r ? void res.json({ ok: true, ...r }) : void res.status(400).json({ error: 'bad spec' })
    }

    // «✨ Варіанти» напису — лише підказки агента, нічого не зберігає
    if (b.action === 'photo_ideas') {
      const { code, ...r } = await photoTitles(b.id, b.spec)
      return void res.status(code).json(code === 200 ? { ok: true, ...r } : r)
    }

    // «Запам'ятати для всіх» (сет 6): шрифти й розміри стилю → render_prefs (global). Так виглядатимуть усі пости цього стилю,
    // крім фото, де текст Іри власний і затверджених до сету 6. preset: null — повернути стандартний
    if (b.action === 'style_pref') {
      if (!isStyle(b.style)) return void res.status(400).json({ error: 'bad style' })
      if (b.preset === null) {
        await resetPreset(b.style)
        return void res.json({ ok: true, preset: null })
      }
      return void res.json({ ok: true, preset: await savePreset(b.style, b.preset) })
    }

    // «Зберегти» в редакторі: одна нова версія (не на кожен тап) з тим самим текстом поста — render_params.photo_spec[media_id], source 'ira'
    // (агент цей слайд більше не перегенеровує). Старі текстові правки фото (title / kicker / вгору-вниз / розмір) прибираємо — діє спека;
    // кроп, обробка, яскравість лишаються. spec: null — «Повернути текст агента»
    if (b.action === 'photo_spec') {
      const mid = String(b.media_id ?? '')
      const spec = b.spec === null ? null : cleanSpec(b.spec)
      if (!mid || (b.spec !== null && !spec)) return void res.status(400).json({ error: 'bad spec' })
      const p = await db().from('content_plan').select('review_status, version_no, current_version_id, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data?.current_version_id || p.data.version_no !== expected || p.data.published_at || p.data.review_status === 'regenerating') return void conflict()
      const v = await db().from('post_versions').select('media_ids, render_params').eq('id', p.data.current_version_id).maybeSingle()
      if (v.error) throw v.error
      if (!((v.data?.media_ids as string[] | null) ?? []).includes(mid)) return void res.status(400).json({ error: 'фото не з цього поста' })
      const params = (v.data?.render_params as Record<string, unknown> | null) ?? {}
      const specs = { ...((params.photo_spec as Record<string, PhotoSpec> | undefined) ?? {}) }
      const edits = { ...((params.photo_edits as Record<string, PhotoEdit> | undefined) ?? {}) }
      if (spec) specs[mid] = spec
      else delete specs[mid]
      // Стиль поста (сет 6): обрала на обкладинці «Готель / Думка / Мінімал» → підписи фото 2–10 (текст агента) теж у цій парі
      const style = isStyle(b.style) ? { visual_style: b.style } : {}
      if (edits[mid]) {
        const { title: _t, kicker: _k, text: _x, size: _s, width: _w, veil: _v, ...rest } = edits[mid]
        if (Object.keys(rest).length) edits[mid] = rest
        else delete edits[mid]
      }
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id, p_text: null, p_trigger: 'photo_edit', p_expected_version_no: expected,
        p_render_params: { ...params, ...style, photo_edits: edits, photo_spec: specs }, p_prompt_version: 'photo_look', p_review_status: p.data.review_status,
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      return void res.json({ ok: true })
    }

    // Водяний знак на всіх фото поста (горизонтальний / рукописний / без) — нова версія з тим самим текстом,
    // лише render_params.wm; агент не задіяний (раніше «заміни знак» у «До фото» йшло в генератор і переписувало текст)
    // media_id + on (правка Іри 22.12): знак лише на цьому фото — є / нема (render_params.wm_slides); дефолт — без знака на обкладинці
    if (b.action === 'watermark') {
      const one = typeof b.media_id === 'string' && typeof b.on === 'boolean'
      if (!one && !POST_WM.includes(b.wm as PostWm)) return void res.status(400).json({ error: 'bad wm' })
      const p = await db().from('content_plan').select('review_status, version_no, current_version_id, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data?.current_version_id || p.data.version_no !== expected || p.data.published_at || p.data.review_status === 'regenerating') return void conflict()
      const v = await db().from('post_versions').select('render_params, media_ids').eq('id', p.data.current_version_id).maybeSingle()
      if (v.error) throw v.error
      const params = (v.data?.render_params as Record<string, unknown> | null) ?? {}
      let next: Record<string, unknown>
      if (one) {
        const ids = (v.data?.media_ids as string[] | null) ?? []
        const mid = String(b.media_id)
        if (!ids.includes(mid)) return void conflict()
        const slides = { ...((params.wm_slides as Record<string, boolean> | undefined) ?? {}) }
        if (b.on === wmDefaultOn(ids[0] === mid)) delete slides[mid]
        else slides[mid] = Boolean(b.on)
        if (JSON.stringify(slides) === JSON.stringify(params.wm_slides ?? {})) return void res.json({ ok: true })
        next = { ...params, wm_slides: slides }
      } else {
        if ((params.wm ?? 'wm1') === b.wm) return void res.json({ ok: true })
        next = { ...params, wm: b.wm }
      }
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id, p_text: null, p_trigger: 'photo_edit', p_expected_version_no: expected,
        p_render_params: next, p_prompt_version: 'photo_look', p_review_status: p.data.review_status,
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      return void res.json({ ok: true })
    }

    // «Бракує даних»: Іра відповідає текстом на питання агента → data_requests.answer → n8n Data Answer
    // (факт у досьє готелю / туру + генерація поста). Не всі відповіді — зберігаємо, пост чекає решти
    if (b.action === 'answer_data') {
      const given = new Map<string, string>()
      for (const a of Array.isArray(b.answers) ? b.answers.slice(0, 20) : []) {
        const text = String(a?.answer ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_ANSWER)
        if (a?.id && UUID.test(a.id) && text) given.set(a.id, text)
      }
      if (!given.size) return void res.status(400).json({ error: 'порожні відповіді' })
      const p = await db().from('content_plan').select('id, hotel_id, tour_id, review_status, version_no, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data || p.data.version_no !== expected || p.data.published_at || !['needs_data', 'ready_for_review', 'changes_requested'].includes(p.data.review_status)) return void conflict()
      const open = await openQuestions(p.data)
      const ids = open.map((q) => q.id).filter((x) => given.has(x))
      if (!ids.length) return void conflict()
      const remaining = open.length - ids.length
      // Усі відповіді є → спершу «забираємо» пост у роботу (захист від подвійного тапу), потім пишемо відповіді
      const regenerate = remaining === 0
      const was = p.data.review_status as string
      if (regenerate) {
        const c = await db().from('content_plan')
          .update({ review_status: 'regenerating', review_note: null, updated_at: new Date().toISOString() })
          .eq('id', b.id).eq('version_no', expected).eq('review_status', was).is('published_at', null)
          .select('id')
        if (c.error) throw c.error
        if (!c.data?.length) return void conflict()
      }
      const at = new Date().toISOString()
      for (const id of ids) {
        const r = await db().from('data_requests')
          .update({ answer: given.get(id), status: 'answered', answered_via: 'text', answered_at: at })
          .eq('id', id).eq('status', 'open')
        if (r.error) {
          if (regenerate) await db().from('content_plan').update({ review_status: was }).eq('id', b.id).eq('review_status', 'regenerating')
          throw r.error
        }
      }
      if (!regenerate) return void res.json({ ok: true, queued: false, remaining })
      const queued = await notifyN8n({ content_plan_id: b.id, expected_version_no: expected, author_tg_id: user.id, via: 'text', prev_status: was }, 'travellab-data-answer')
      if (!queued) {
        // n8n недоступний — відповіді збережені, пост допише ранковий Buffer Filler (бере вже дані відповіді)
        await db().from('content_plan').update({ review_status: was, review_note: 'Data Answer: n8n недоступний' }).eq('id', b.id).eq('review_status', 'regenerating')
      }
      return void res.json({ ok: true, queued, remaining: 0 })
    }

    if (b.action === 'upload_url') {
      if (b.kind === 'video') {
        const ext = b.ext === 'mp4' ? 'mp4' : b.ext === 'mov' ? 'mov' : null
        if (!ext) return void res.status(400).json({ error: 'лише .mov або .mp4' })
        return void res.json({ ok: true, ...(await uploadUrl(b.id, ext)) })
      }
      return void res.json({ ok: true, ...(await uploadUrl(b.id)) })
    }

    // Своє відео (одне за раз): файл уже в Storage → media (queued) → ОДНА нова версія, як add_photo. Воркер на VPS нормалізує кліп.
    // Межі (3–15 с, ≤50 МБ) перевіряємо тут ще раз — апка могла помилитись, а воркер платить за кожну хвилину
    if (b.action === 'add_video') {
      const i = (Array.isArray(b.items) ? b.items : [])[0]
      if (!i || !isUploadPath(String(b.id), String(i.path ?? ''), true)) return void res.status(400).json({ error: 'bad path' })
      const cfg = await getSettings(['carousel_video_min_sec', 'carousel_video_max_sec', 'carousel_video_max_mb'])
      const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
      const minSec = num(cfg.carousel_video_min_sec, 3), maxSec = num(cfg.carousel_video_max_sec, 15), maxMb = num(cfg.carousel_video_max_mb, 50)
      const dur = Number(i.dur)
      if (!Number.isFinite(dur) || dur < minSec) return void res.status(400).json({ error: `Відео коротше ${minSec} с — Instagram такі не приймає` })
      if (dur > maxSec + 0.5) return void res.status(400).json({ error: `Відео довше ${maxSec} с — обріж у «Фото» на телефоні` })
      const real = await uploadSize(String(i.path))
      if (real === null || real <= 0) return void res.status(400).json({ error: 'файл не завантажився' })
      if (real > maxMb * 1024 * 1024) return void res.status(400).json({ error: `Файл більший за ${maxMb} МБ — обріж відео або знімай 1080p` })
      const p = await db().from('content_plan').select('hotel_id, review_status, version_no, current_version_id, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data || p.data.version_no !== expected || p.data.published_at || p.data.review_status === 'regenerating') return void conflict()
      const v = p.data.current_version_id
        ? await db().from('post_versions').select('media_ids').eq('id', p.data.current_version_id).maybeSingle()
        : { data: { media_ids: [] as string[] }, error: null }
      if (v.error) throw v.error
      const ids = [...((v.data?.media_ids as string[] | undefined) ?? [])]
      const slide = Number(b.slide_idx)
      const replace = b.mode === 'replace' && Number.isInteger(slide) && slide >= 0 && slide < ids.length
      if (!replace && ids.length >= 10) return void res.status(400).json({ error: 'У каруселі вже 10 слайдів — максимум' })
      const dim = (x: unknown) => (Number.isInteger(x) && (x as number) > 0 && (x as number) < 20000 ? (x as number) : null)
      const mime = i.mime === 'video/mp4' ? 'video/mp4' : 'video/quicktime'
      const mid = await insertOwnVideo({ hotel_id: p.data.hotel_id, src_path: String(i.path), dur, width: dim(i.width), height: dim(i.height), mime, size: real })
      const replaced = replace ? ids[slide] : null
      if (replace) ids[slide] = mid
      else ids.push(mid)
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id, p_text: null, p_trigger: 'own_photo', p_expected_version_no: expected,
        p_media_ids: ids.slice(0, 10), p_prompt_version: 'own-video', p_review_status: p.data.review_status,
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      if (replaced) await carrySlide((r.data as { id: string }).id, replaced, mid)
      return void res.json({ ok: true, media_ids: [mid], added: 1 })
    }

    // Одне фото (path) або кілька за раз (items) — завжди ОДНА нова версія. Текст і статус поста не чіпаємо:
    // працює і на затвердженому пості (лишається затвердженим, текст той самий)
    if (b.action === 'add_photo') {
      const items = (Array.isArray(b.items) && b.items.length ? b.items : [{ path: b.path, width: b.width, height: b.height }]).slice(0, 10)
      if (items.some((i) => !isUploadPath(String(b.id), String(i.path ?? '')))) return void res.status(400).json({ error: 'bad path' })
      if (!(await Promise.all(items.map((i) => uploadExists(String(i.path))))).every(Boolean)) return void res.status(400).json({ error: 'файл не завантажився' })
      const p = await db().from('content_plan').select('hotel_id, review_status, version_no, current_version_id, published_at').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (!p.data || p.data.version_no !== expected || p.data.published_at || p.data.review_status === 'regenerating') return void conflict()
      const v = p.data.current_version_id
        ? await db().from('post_versions').select('media_ids').eq('id', p.data.current_version_id).maybeSingle()
        : { data: { media_ids: [] as string[] }, error: null }
      if (v.error) throw v.error
      const dim = (x: unknown) => (Number.isInteger(x) && (x as number) > 0 && (x as number) < 20000 ? (x as number) : null)
      const newIds: string[] = []
      for (const i of items) newIds.push(await insertOwnMedia({ hotel_id: p.data.hotel_id, storage_path: String(i.path), width: dim(i.width), height: dim(i.height) }))
      const ids = [...((v.data?.media_ids as string[] | undefined) ?? [])]
      const slide = Number(b.slide_idx)
      let replaced: string | null = null
      if (b.mode === 'replace' && newIds.length === 1 && Number.isInteger(slide) && slide >= 0 && slide < ids.length) { replaced = ids[slide]; ids[slide] = newIds[0] }
      else ids.push(...newIds)
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id, p_text: null, p_trigger: 'own_photo', p_expected_version_no: expected,
        p_media_ids: ids.slice(0, 10), p_prompt_version: 'own-photo', p_review_status: p.data.review_status,
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      if (replaced) await carrySlide((r.data as { id: string }).id, replaced, newIds[0])
      // Опис і теги — у фоні (n8n Vision), апці не чекати
      await Promise.all(newIds.map((id) => notifyN8n({ media_id: id }, 'travellab-media-describe')))
      return void res.json({ ok: true, media_id: newIds[0], added: newIds.length })
    }

    // Ручна публікація: Іра виклала пост сама → позначка в календарі (і навпаки, якщо помилилась)
    if (b.action === 'publish' || b.action === 'unpublish') {
      const toPublished = b.action === 'publish'
      const r = await db()
        .from('content_plan')
        .update({ review_status: toPublished ? 'published' : 'approved', published_at: toPublished ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .eq('review_status', toPublished ? 'approved' : 'published')
        .select('id')
      if (r.error) throw r.error
      return r.data?.length ? void res.json({ ok: true }) : void conflict()
    }

    // ⭐ «найкращий»: зірка на версії, яку Іра бачить зараз (приклад для генератора). Повторний тап знімає
    if (b.action === 'golden') {
      const plan = await db().from('content_plan').select('current_version_id').eq('id', b.id).eq('version_no', expected).maybeSingle()
      if (plan.error) throw plan.error
      if (!plan.data?.current_version_id) return void conflict()
      const on = b.on !== false
      const r = await db()
        .from('post_versions')
        .update({ is_golden: on, golden_at: on ? new Date().toISOString() : null })
        .eq('id', plan.data.current_version_id)
        .select('id')
      if (r.error) throw r.error
      return r.data?.length ? void res.json({ ok: true }) : void conflict()
    }

    // «💬 Написали з цього поста»: on=true → +1 звернення (рядок post_inquiries), on=false → зняти останнє.
    // Лише для викладених постів; без таблиці (SQL 014) — 503 schema_pending, апка кнопку й так не показує
    if (b.action === 'inquiry') {
      const p = await db().from('content_plan').select('review_status').eq('id', b.id).maybeSingle()
      if (p.error) throw p.error
      if (p.data?.review_status !== 'published') return void conflict()
      if (b.on !== false) {
        const r = await db().from('post_inquiries').insert({ content_plan_id: b.id, author_tg_id: user.id })
        if (r.error) throw r.error
      } else {
        const last = await db().from('post_inquiries').select('id').eq('content_plan_id', b.id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1)
        if (last.error) throw last.error
        if (last.data?.length) {
          const d = await db().from('post_inquiries').delete().eq('id', last.data[0].id)
          if (d.error) throw d.error
        }
      }
      const counts = await inquiryCounts([b.id])
      return void res.json({ ok: true, inquiries: counts?.get(b.id) ?? 0 })
    }

    // Іра пропускає будь-який пост (і ненаписаний слот «planned»): зникає з черги й календаря, лишається в «Пропущені» (План).
    // skipped_from — статус до пропуску, з нього «Повернути» (unskip) відновлює пост. Причина — необовʼязкова
    if (b.action === 'skip') {
      const cur = await db().from('content_plan').select('review_status, published_at').eq('id', b.id).maybeSingle()
      if (cur.error) throw cur.error
      const from = cur.data?.review_status as string | undefined
      if (!from || cur.data?.published_at || !['planned', 'ready_for_review', 'changes_requested', 'needs_data', 'approved'].includes(from)) return void conflict()
      const reason = String(b.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null
      const r = await db()
        .from('content_plan')
        .update({ review_status: 'skipped', skipped_from: from, skip_reason: reason, updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .eq('review_status', from)
        .is('published_at', null)
        .select('id')
      if (r.error) throw r.error
      return r.data?.length ? void res.json({ ok: true }) : void conflict()
    }

    // «Повернути» пропущений пост: назад у статус, з якого пропустили (затверджений — лише якщо дата не минула)
    if (b.action === 'unskip') {
      const cur = await db().from('content_plan').select('review_status, skipped_from, current_version_id, scheduled_for').eq('id', b.id).maybeSingle()
      if (cur.error) throw cur.error
      if (cur.data?.review_status !== 'skipped') return void conflict()
      let back = String(cur.data.skipped_from ?? '')
      if (!['planned', 'ready_for_review', 'changes_requested', 'needs_data', 'approved'].includes(back)) back = cur.data.current_version_id ? 'ready_for_review' : 'planned'
      if (back === 'approved' && cur.data.scheduled_for && cur.data.scheduled_for < kyivNow().date) back = 'ready_for_review'
      const r = await db()
        .from('content_plan')
        .update({ review_status: back, skipped_from: null, skip_reason: null, review_note: null, updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .eq('review_status', 'skipped')
        .select('id')
      if (r.error) throw r.error
      return r.data?.length ? void res.json({ ok: true }) : void conflict()
    }

    // «Повернути» не вийшов пост: назад в approved, дата — сьогодні (інакше його знову відмітить missed)
    if (b.action === 'unmiss') {
      const r = await db()
        .from('content_plan')
        .update({ review_status: 'approved', scheduled_for: kyivNow().date, updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .eq('review_status', 'missed')
        .select('id')
      if (r.error) throw r.error
      return r.data?.length ? void res.json({ ok: true }) : void conflict()
    }

    if (b.action === 'unapprove') {
      const r = await db()
        .from('content_plan')
        .update({ review_status: 'ready_for_review', approved_at: null, updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .eq('review_status', 'approved')
        .is('published_at', null)
        .select('id')
      if (r.error) throw r.error
      return r.data?.length ? void res.json({ ok: true }) : void conflict()
    }

    if (b.action === 'comment') {
      const text = (b.text ?? '').trim().slice(0, MAX_COMMENT)
      const photo = (b.photo ?? '').trim().slice(0, MAX_COMMENT)
      if (!text && !photo) return void res.status(400).json({ error: 'empty comment' })

      // Спершу «забираємо» пост у роботу — якщо хтось/щось уже змінило версію, нічого не пишемо
      const r = await db()
        .from('content_plan')
        .update({ review_status: 'regenerating', approved_at: null, updated_at: new Date().toISOString() })
        .eq('id', b.id)
        .eq('version_no', expected)
        .in('review_status', ['ready_for_review', 'changes_requested', 'needs_data', 'approved'])
        .is('published_at', null)
        .select('id, current_version_id')
      if (r.error) throw r.error
      if (!r.data?.length) return void conflict()
      const versionId = r.data[0].current_version_id as string | null

      const rows = [
        text && { content_plan_id: b.id, version_id: versionId, target: 'text', body: text, chips: (b.chips_text ?? []).slice(0, 10), author_tg_id: user.id },
        photo && { content_plan_id: b.id, version_id: versionId, target: 'photo', body: photo, chips: (b.chips_photo ?? []).slice(0, 10), author_tg_id: user.id },
      ].filter(Boolean)
      const c = await db().from('review_comments').insert(rows).select('id, target')
      if (c.error) throw c.error

      const queued = await notifyN8n({ content_plan_id: b.id, expected_version_no: expected, comment_ids: (c.data ?? []).map((x) => x.id) })
      if (!queued) {
        // n8n недоступний / не налаштований — правка збережена, пост чекає ручної обробки
        await db().from('content_plan').update({ review_status: 'changes_requested' }).eq('id', b.id).eq('review_status', 'regenerating')
      }
      return void res.json({ ok: true, queued })
    }

    if (b.action === 'restore') {
      if (!b.version_id || !UUID.test(b.version_id)) return void res.status(400).json({ error: 'bad version_id' })
      const v = await db().from('post_versions').select('*').eq('id', b.version_id).eq('content_plan_id', b.id).maybeSingle()
      if (v.error) throw v.error
      if (!v.data) return void res.status(404).json({ error: 'version not found' })
      // Повернення = нова версія з текстом старої (історія не губиться)
      const r = await db().rpc('tl_add_version', {
        p_content_plan_id: b.id,
        p_text: v.data.text,
        p_trigger: 'manual',
        p_expected_version_no: expected,
        p_hooks: v.data.hooks,
        p_form: v.data.form,
        p_key_idea: v.data.key_idea,
        p_media_ids: v.data.media_ids,
        p_rendered_urls: v.data.rendered_urls,
        p_render_params: v.data.render_params,
        p_prompt_version: `restore v${v.data.version_no}`,
        p_review_status: 'ready_for_review',
      })
      if (r.error) {
        if (r.error.code === 'P0409' || /version_conflict/.test(r.error.message)) return void conflict()
        throw r.error
      }
      return void res.json({ ok: true, version: r.data })
    }

    res.status(400).json({ error: 'unknown action' })
  } catch (e) {
    if (!failSchema(res, e)) fail(res, e)
  }
}
