import type { VercelRequest, VercelResponse } from '@vercel/node'
import { db, fail, requireUser } from '../server/http.js'
import { failSchema } from '../server/schema.js'
import { COVER_ONLY_ERR, FINAL_RESET, PUBLISHED_ERR, ackRemount, cleanPlan, coverMedia, coverTitles, draftMeta, getVideo, isCoverOnly, listVideoGaps, listVideos, previewCover, requestRemount, resendFinal, rewriteCaption, saveCaption, saveCover, sendCover } from '../server/video.js'
import { markPosted, unmarkPosted } from '../server/video_publish.js'
import { addRef, hideRef, listRefs, refUploadUrl, retryRef } from '../server/video_refs.js'

const COVER_ACTIONS = new Set(['cover_preview', 'cover', 'cover_send', 'cover_media', 'cover_titles', 'skip', 'remount_ok'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Сторіз / рілс на перегляд (SQL 018 video_drafts).
// GET → { items, gaps, refs } (список для «Сьогодні»; gaps — слоти, де агенту бракує кадрів, SQL 021; refs — відео-референси, SQL 029) · GET ?id= → { video } (редактор, файли — signed URL)
// POST { action: 'save', id, plan, expected_updated_at? } — правки тексту / знака / обкладинки
//      { action: 'approve', id, plan? } — затвердити (з планом — спершу зберегти) · 'unapprove' · 'skip' — не публікувати
//      { action: 'resend', id } — готове відео (SQL 019) ще раз у чат того, хто натиснув → { ok, sent_at }
//      { action: 'remount', id, kind: 'remove'|'replace'|'moment'|'reorder'|'shorter'|'music'|'novoice', shot?, start?, order?, mood?, expected_updated_at? } —
//        перемонтаж кадрів (SQL 020, воркер montage-test/remount_worker.py, 30–90 с); поки йде — save / approve → 409.
//        music — інший трек (сет 6), novoice — прибрати голос; голос (kind 'voice') кладе бот WF-055 сам, не апка
//      { action: 'remount_ok', id } — Іра прочитала підсумок перемонтажу (remount.note / error)
//      { action: 'caption', id, caption } — підпис до поста (SQL 022); готове відео не скидає → { ok, caption }
//      { action: 'caption_ai', id, comment, chips?, caption? } — AI переписує підпис за правкою Іри (SQL 023, n8n WF-061, 10–30 с);
//        caption — текст з поля (може бути не збережений); відео не чіпає → { ok, caption, before }
//      { action: 'posted', id } — «✅ Виклала» (Instagram / TG вручну) → { ok, published_at }; після цього правки → 409
//      { action: 'cover_preview', id, spec } — обкладинка (SQL 025, сет 2) 540×960 тим самим satori, що файл → { ok, jpg: data URL, t }
//      { action: 'cover', id, spec } — зберегти cover_spec {bg: {kind: 'frame', t} | {kind: 'media', media_id}, kicker, title, y, wm}; затвердження не скидає,
//        готове відео вже є — cover.jpg перемальовується тут же → { ok, cover_spec, updated_at, file }
//      { action: 'cover_send', id } — обкладинка файлом у чат того, хто натиснув → { ok, sent_at }
//      { action: 'cover_media', id } — фото з бази для фону (сет 3): цього місця першими, вертикальні першими → { ok, items: [{media_id, url, here, vertical}] }
//      { action: 'cover_titles', id, spec? } — 3–4 AI-варіанти заголовка (n8n «Video Cover Titles», 5–20 с); нічого не зберігає → { ok, titles }
// Референси (SQL 029, воркер montage-test/video_refs.py), без id відео:
//      { action: 'ref_add', url? | path? | paths?[], note? } — посилання на чужий рілс або файл(и) (після ref_upload_url; paths — до 10 відео
//        одного прикладу, напр. уся карусель, SQL 032) → { ok, ref }
//      { action: 'ref_upload_url', ext: 'mov'|'mp4' } → { ok, path, signed_url } · { action: 'ref_retry' | 'ref_hide', ref_id }
// Відповідь POST → { ok, status, updated_at }. Фінальний mp4 з шарами збирає montage-test/final_worker.py (бере approved без final_path);
// save / approve / unapprove чистять final_* — після правки воркер збирає нове відео
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const user = requireUser(req, res)
  if (!user) return
  try {
    if (req.method === 'GET') {
      const id = String(req.query.id ?? '')
      if (!id) {
        const [items, gaps, refs] = await Promise.all([listVideos(), listVideoGaps(), listRefs()])
        return void res.json({ items, gaps, refs })
      }
      if (!UUID.test(id)) return void res.status(400).json({ error: 'bad id' })
      const video = await getVideo(id)
      if (!video) return void res.status(404).json({ error: 'not found' })
      return void res.json({ video })
    }
    if (req.method !== 'POST') return void res.status(405).json({ error: 'GET / POST only' })

    const b = (req.body ?? {}) as Record<string, unknown>
    if (b.action === 'ref_add') {
      const { code, ...r } = await addRef(b, user.id)
      return void res.status(code).json(code === 200 ? { ok: true, ...r } : r)
    }
    if (b.action === 'ref_upload_url') return void res.json({ ok: true, ...(await refUploadUrl(b.ext === 'mov' ? 'mov' : 'mp4')) })
    if (b.action === 'ref_retry' || b.action === 'ref_hide') {
      const rid = String(b.ref_id ?? '')
      if (!UUID.test(rid)) return void res.status(400).json({ error: 'bad ref_id' })
      if (b.action === 'ref_hide') return void res.json({ ok: await hideRef(rid) })
      const { code, ...r } = await retryRef(rid)
      return void res.status(code).json(code === 200 ? { ok: true } : r)
    }
    const id = String(b.id ?? '')
    if (!UUID.test(id)) return void res.status(400).json({ error: 'bad id' })
    // «лише обкладинка» (SQL 033): затвердити / перемонтувати / опублікувати нічого — лише обкладинка й «не публікувати»
    if (!COVER_ACTIONS.has(String(b.action)) && (await isCoverOnly(id))) return void res.status(409).json({ error: COVER_ONLY_ERR })
    if (b.action === 'resend') {
      const r = await resendFinal(id, user.id)
      if (r === 'not_found') return void res.status(404).json({ error: 'not found' })
      if (r === 'not_ready') return void res.status(409).json({ error: 'Відео ще монтується — надішлю в чат, щойно буде готове.' })
      return void res.json({ ok: true, ...r })
    }
    if (b.action === 'remount') {
      const { code, ...r } = await requestRemount(id, b, user.id)
      return void res.status(code).json(code === 200 ? { ok: true, ...r } : r)
    }
    if (b.action === 'remount_ok') return void res.json({ ok: await ackRemount(id) })
    if (b.action === 'caption') {
      const r = await saveCaption(id, b.caption)
      if (!r) return void res.status(409).json({ error: PUBLISHED_ERR })
      return void res.json({ ok: true, ...r })
    }
    if (b.action === 'caption_ai') {
      const { code, ...r } = await rewriteCaption(id, b, user.id)
      return void res.status(code).json(code === 200 ? { ok: true, ...r } : r)
    }
    if (b.action === 'cover_preview' || b.action === 'cover' || b.action === 'cover_send') {
      const { code, ...r } = b.action === 'cover_preview' ? await previewCover(id, b.spec)
        : b.action === 'cover' ? await saveCover(id, b.spec) : await sendCover(id, user.id)
      return void res.status(code).json(code === 200 ? { ok: true, ...r } : r)
    }
    if (b.action === 'cover_media' || b.action === 'cover_titles') {
      const { code, ...r } = b.action === 'cover_media' ? await coverMedia(id) : await coverTitles(id, b.spec)
      return void res.status(code).json(code === 200 ? { ok: true, ...r } : r)
    }
    if (b.action === 'unposted') {
      return (await unmarkPosted(id)) ? void res.json({ ok: true }) : void res.status(409).json({ error: 'Позначки вже нема.' })
    }
    if (b.action === 'posted') {
      const r = await markPosted(id, user.id)
      if (r === 'not_found') return void res.status(404).json({ error: 'not found' })
      if (r === 'not_ready') return void res.status(409).json({ error: 'Відео ще не затверджене або не змонтоване.' })
      return void res.json({ ok: true, ...r })
    }
    const now = new Date().toISOString()
    const row: Record<string, unknown> = { updated_at: now }

    if (b.action === 'save' || b.action === 'approve' || b.action === 'unapprove' || b.action === 'skip') {
      const meta = await draftMeta(id)
      if (!meta) return void res.status(404).json({ error: 'not found' })
      if (meta.published) return void res.status(409).json({ error: PUBLISHED_ERR })
      // воркер перемонтовує кадри й сам переназначить тексти — правка зараз загубилась би
      if (meta.remounting && b.action !== 'skip') return void res.status(409).json({ error: 'Перемонтовую кадри — зачекай хвилинку, потім зміниш текст.' })
      if (b.action === 'save' || (b.action === 'approve' && b.plan !== undefined)) {
        const plan = cleanPlan(b.plan, meta.n, meta.dur)
        if (!plan) return void res.status(400).json({ error: 'bad plan' })
        row.plan = plan
      }
    }
    if (b.action !== 'skip') Object.assign(row, FINAL_RESET)
    if (b.action === 'approve') Object.assign(row, { status: 'approved', approved_at: now, approved_by: user.id })
    else if (b.action === 'unapprove') Object.assign(row, { status: 'ready_for_review', approved_at: null, approved_by: null })
    else if (b.action === 'skip') row.status = 'skipped'
    else if (b.action !== 'save') return void res.status(400).json({ error: 'bad action' })

    let q = db().from('video_drafts').update(row).eq('id', id)
    // Іра і Влад можуть правити одне відео — не затираємо чужі правки мовчки
    if (b.action === 'save' && b.expected_updated_at) q = q.eq('updated_at', String(b.expected_updated_at))
    const r = await q.select('status, updated_at')
    if (r.error) throw r.error
    if (!r.data?.length) {
      return void res.status(b.action === 'save' && b.expected_updated_at ? 409 : 404).json({
        error: b.action === 'save' && b.expected_updated_at ? 'Це відео щойно змінили з іншого телефона — відкрий його ще раз.' : 'not found',
      })
    }
    res.json({ ok: true, ...(r.data[0] as { status: string; updated_at: string }) })
  } catch (e) {
    if (!failSchema(res, e)) fail(res, e)
  }
}
