import { useEffect, useRef, useState } from 'react'
import { addVideoRef, videoRefAction, videoRefUploadUrl } from '../lib/api'
import { probeClip, putClip } from '../lib/clip'
import { haptic, isDemo } from '../lib/tg'
import type { VideoRef } from '../lib/video'
import { Label } from './ui'

// Відео-референс (SQL 029, Сет 3): Іра кидає посилання на чужий рілс (або сам файл) → агент повторює монтаж з її кадрів
// (montage-test/video_refs.py, 1–3 хв) → чернетка з'являється у «Відео» вище. Збирає з того, що є (21.12); «зробимо пізніше» — лише коли
// кадрів зовсім нема, без «бракує даних» в очах Іри (конкретика — video_refs.need для Влада).
const REF_LIM = { minSec: 1, maxSec: 180, maxMb: 100 }
// Кілька файлів = один приклад (усі відео каруселі по порядку), SQL 032. Іра 18.12: «не можу декілька одразу вибрати»
const MAX_FILES = 10
// Етапи воркера (video_refs.py): у черзі → скачую → розбираю → збираю → готово / бракує
const STAGES = ['У черзі', 'Скачую', 'Розбираю', 'Шукаю кадри, яких бракує', 'Збираю']
const STAGE_AT: Record<string, number> = { download: 1, analyze: 2, search: 3, build: 4 }
const POLL_MS = 5000

export function VideoRefs({ refs, onChanged, onOpenVideo }: { refs: VideoRef[]; onChanged: () => void; onOpenVideo: (id: string) => void }) {
  const [url, setUrl] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  // поки агент працює — оновлюємо список раз на 5 с
  const pending = refs.some((r) => r.status === 'queued' || r.status === 'working')
  useEffect(() => {
    if (!pending) return
    const t = setInterval(onChanged, POLL_MS)
    return () => clearInterval(t)
  }, [pending, onChanged])

  const send = async (p: { url?: string; path?: string; paths?: string[] }) => {
    await addVideoRef({ ...p, note: note.trim() || undefined })
    haptic('success')
    setUrl('')
    setNote('')
    setMsg('Прийняла ✓ Статус — нижче, у цій же картці. Зазвичай 2–3 хвилини, коли буде готово — напишу в Telegram.')
    onChanged()
  }

  const submitUrl = async () => {
    if (!/https?:\/\//.test(url)) return setMsg('Встав посилання на рілс (Instagram → ⋯ → «Копіювати посилання»)')
    setBusy('Надсилаю…')
    try { await send({ url: url.trim() }) } catch (e) { haptic('error'); setMsg(e instanceof Error ? e.message : 'Не вийшло') } finally { setBusy('') }
  }

  const pickFiles = async (list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (!files.length) return
    if (files.length > MAX_FILES) return setMsg(`Не більше ${MAX_FILES} відео за раз — як в одній каруселі`)
    setBusy('Перевіряю відео…')
    try {
      const paths: string[] = []
      for (const [i, file] of files.entries()) {
        const clip = await probeClip(file, REF_LIM)
        URL.revokeObjectURL(clip.preview)
        const u = await videoRefUploadUrl(clip.ext)
        const tag = files.length > 1 ? `${i + 1} з ${files.length} · ` : ''
        if (!isDemo) await putClip(u.signed_url, file, (pct) => setBusy(`Завантажую ${tag}${pct}%`))
        paths.push(u.path)
      }
      await send(paths.length === 1 ? { path: paths[0] } : { paths })
    } catch (e) {
      haptic('error')
      setMsg(e instanceof Error ? e.message : 'Відео не завантажилось')
    } finally {
      setBusy('')
    }
  }

  const act = async (action: 'ref_retry' | 'ref_hide', id: string) => {
    try { await videoRefAction(action, id); haptic('tap'); onChanged() } catch (e) { setMsg(e instanceof Error ? e.message : 'Не вийшло') }
  }

  return (
    <>
      <Label>🎞 Відео як у референсі</Label>
      <div className="card">
        <div className="text-[13.5px] leading-snug" style={{ color: 'var(--hint)' }}>
          Сподобався чужий рілс чи карусель з відео? Встав посилання — агент повторить монтаж (ритм, тип кадрів, де текст) з твоїх відео, навіть якщо точно таких кадрів нема. Їхній текст і музику не копіює.
        </div>
        <input className="in mt-2.5 block w-full" inputMode="url" placeholder="https://www.instagram.com/reel/…" value={url} disabled={Boolean(busy)}
          onChange={(e) => { setUrl(e.target.value); setMsg('') }} />
        <input className="in mt-2 block w-full" placeholder="Про що (необовʼязково): «Мальдіви, для пари»" value={note} maxLength={300} disabled={Boolean(busy)}
          onChange={(e) => setNote(e.target.value)} />
        <button className="btn mt-2.5" disabled={Boolean(busy) || !url.trim()} onClick={() => void submitUrl()}>{busy || 'Зробити так само'}</button>
        <button className="btn sec mt-2" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()}>Надіслати файли</button>
        <input ref={fileRef} type="file" accept="video/*" multiple hidden onChange={(e) => { void pickFiles(e.target.files); e.target.value = '' }} />
        {msg && <div className="mt-2 text-[13px] leading-snug">{msg}</div>}
        <div className="mt-1.5 text-[12px] leading-snug" style={{ color: 'var(--hint)' }}>Файлами — лише приклад, який подобається (не свої кадри: їх агент бере з бібліотеки сам). Карусель — виділи всі її відео одразу, це буде один приклад. З YouTube — одразу файлом.</div>

        {refs.map((r) => <RefRow key={r.id} r={r} onOpenVideo={onOpenVideo} act={act} />)}
      </div>
    </>
  )
}

function RefRow({ r, onOpenVideo, act }: { r: VideoRef; onOpenVideo: (id: string) => void; act: (a: 'ref_retry' | 'ref_hide', id: string) => void }) {
  const src = (r.files ?? 0) > 1 ? `${r.files} файли` : r.file ? 'Твій файл' : shortUrl(r.url)
  const working = r.status === 'queued' || r.status === 'working'
  return (
    <div className="mt-3 pt-2.5" style={{ borderTop: '.5px solid var(--line)' }}>
      <div className="flex items-center gap-2">
        <b className="min-w-0 flex-1 truncate text-[14px]">{src}{r.note ? ` · ${r.note}` : ''}</b>
        <span className="chip" style={r.status === 'ready' ? { background: 'var(--ok)', color: '#fff' } : r.status === 'gap' || r.status === 'error' ? { background: '#C9B27C', color: '#fff' } : undefined}>
          {working ? (r.status === 'queued' ? 'у черзі' : 'працюю') : r.status === 'ready' ? 'готово' : r.status === 'gap' ? 'зробимо пізніше' : 'не вийшло'}
        </span>
      </div>
      {working && <Progress r={r} />}
      {r.summary && <div className="mt-1 text-[13px] leading-snug" style={{ color: 'var(--hint)' }}>Що в референсі: {r.summary}{r.shots ? ` (${r.shots} кадрів за ${Math.round(r.dur ?? 0)} с)` : ''}</div>}
      {r.status === 'ready' && r.stock && <div className="mt-1 text-[13px] leading-snug" style={{ color: 'var(--hint)' }}>{r.stock}</div>}
      {r.status === 'ready' && r.why && <div className="mt-1 text-[13px] leading-snug">{r.why}</div>}
      {r.status === 'gap' && <div className="mt-1 text-[13px] leading-snug">Розібрала. Цей рілс зберу трохи пізніше — Влад підкине кадри. Тобі нічого робити не треба.</div>}
      {r.error && <div className="mt-1 text-[13px] leading-snug">{r.error}</div>}
      {r.status === 'ready' && r.draft_id && <button className="btn mt-2" onClick={() => { haptic('tap'); onOpenVideo(r.draft_id!) }}>▶ Подивитись рілс</button>}
      <div className="mt-1.5 flex gap-3 text-[13px]">
        {(r.status === 'gap' || r.status === 'error') && r.url && <button className="font-semibold" onClick={() => act('ref_retry', r.id)}>Спробувати ще</button>}
        {!working && <button style={{ color: 'var(--hint)' }} onClick={() => act('ref_hide', r.id)}>Прибрати</button>}
      </div>
    </div>
  )
}

// Етапи: пройдені — акцентом, поточний — жирно; під ними скільки минуло й скільки зазвичай
function Progress({ r }: { r: VideoRef }) {
  const at = r.status === 'queued' ? 0 : STAGE_AT[r.step ?? ''] ?? 1
  const min = Math.max(0, Math.floor((Date.now() - new Date(r.created_at).getTime()) / 60000))
  return (
    <div className="mt-2">
      <div className="flex gap-1">
        {STAGES.map((_, i) => <span key={i} className="h-1 flex-1 rounded-full" style={{ background: i <= at ? 'var(--accent, #B8975A)' : 'var(--line)', opacity: i === at ? 1 : i < at ? .6 : 1 }} />)}
      </div>
      <div className="mt-1 flex items-center justify-between text-[12.5px]" style={{ color: 'var(--hint)' }}>
        <span><b style={{ color: 'inherit' }}>{at + 1}/{STAGES.length} · {STAGES[at]}</b>{at === 0 ? ' — починаю за кілька секунд' : '…'}</span>
        <span>{min < 1 ? 'щойно' : `${min} хв`} · зазвичай 2–3 хв</span>
      </div>
    </div>
  )
}

function shortUrl(u: string | null) {
  if (!u) return 'Посилання'
  try {
    const x = new URL(u)
    const site = x.hostname.replace(/^www\./, '').replace(/^vm\./, '').split('.')[0]
    return `${site[0].toUpperCase()}${site.slice(1)} · ${x.pathname.split('/').filter(Boolean).slice(-1)[0] ?? ''}`
  } catch {
    return 'Посилання'
  }
}
