import { useEffect, useRef, useState } from 'react'
import { addVideoRef, videoRefAction, videoRefUploadUrl } from '../lib/api'
import { probeClip, putClip } from '../lib/clip'
import { haptic, isDemo } from '../lib/tg'
import type { VideoRef } from '../lib/video'
import { Label } from './ui'

// Відео-референс (SQL 029, Сет 3): Іра кидає посилання на чужий рілс (або сам файл) → агент повторює монтаж з її кадрів
// (montage-test/video_refs.py, 1–3 хв) → чернетка з'являється у «Відео» вище; або каже простими словами, яких кадрів бракує.
const REF_LIM = { minSec: 2, maxSec: 180, maxMb: 100 }
const STEP: Record<string, string> = { download: 'Скачую відео…', analyze: 'Розбираю монтаж…', build: 'Збираю з твоїх кадрів…' }

export function VideoRefs({ refs, onChanged, onOpenVideo }: { refs: VideoRef[]; onChanged: () => void; onOpenVideo: (id: string) => void }) {
  const [url, setUrl] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  // поки агент працює — оновлюємо список раз на 15 с
  const pending = refs.some((r) => r.status === 'queued' || r.status === 'working')
  useEffect(() => {
    if (!pending) return
    const t = setInterval(onChanged, 15000)
    return () => clearInterval(t)
  }, [pending, onChanged])

  const send = async (p: { url?: string; path?: string }) => {
    await addVideoRef({ ...p, note: note.trim() || undefined })
    haptic('success')
    setUrl('')
    setNote('')
    setMsg('Прийняла — розберу й зберу з твоїх кадрів, зазвичай 2–3 хвилини')
    onChanged()
  }

  const submitUrl = async () => {
    if (!/https?:\/\//.test(url)) return setMsg('Встав посилання на рілс (Instagram → ⋯ → «Копіювати посилання»)')
    setBusy('Надсилаю…')
    try { await send({ url: url.trim() }) } catch (e) { haptic('error'); setMsg(e instanceof Error ? e.message : 'Не вийшло') } finally { setBusy('') }
  }

  const pickFile = async (list: FileList | null) => {
    const file = list?.[0]
    if (!file) return
    setBusy('Перевіряю відео…')
    try {
      const clip = await probeClip(file, REF_LIM)
      URL.revokeObjectURL(clip.preview)
      const u = await videoRefUploadUrl(clip.ext)
      if (!isDemo) await putClip(u.signed_url, file, (pct) => setBusy(`Завантажую ${pct}%`))
      await send({ path: u.path })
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
          Сподобався чужий рілс? Встав посилання — агент повторить монтаж (ритм, тип кадрів, де текст) з твоїх відео. Їхній текст і музику не копіює.
        </div>
        <input className="in mt-2.5 block w-full" inputMode="url" placeholder="https://www.instagram.com/reel/…" value={url} disabled={Boolean(busy)}
          onChange={(e) => { setUrl(e.target.value); setMsg('') }} />
        <input className="in mt-2 block w-full" placeholder="Про що (необовʼязково): «Мальдіви, для пари»" value={note} maxLength={300} disabled={Boolean(busy)}
          onChange={(e) => setNote(e.target.value)} />
        <button className="btn mt-2.5" disabled={Boolean(busy) || !url.trim()} onClick={() => void submitUrl()}>{busy || 'Зробити так само'}</button>
        <button className="btn sec mt-2" disabled={Boolean(busy)} onClick={() => fileRef.current?.click()}>Надіслати файл</button>
        <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => { void pickFile(e.target.files); e.target.value = '' }} />
        {msg && <div className="mt-2 text-[13px] leading-snug">{msg}</div>}
        <div className="mt-1.5 text-[12px] leading-snug" style={{ color: 'var(--hint)' }}>Якщо за посиланням не вийде — збережи відео на телефон (або запиши екран) і натисни «Надіслати файл». З YouTube одразу надсилай файлом.</div>

        {refs.map((r) => <RefRow key={r.id} r={r} onOpenVideo={onOpenVideo} act={act} />)}
      </div>
    </>
  )
}

function RefRow({ r, onOpenVideo, act }: { r: VideoRef; onOpenVideo: (id: string) => void; act: (a: 'ref_retry' | 'ref_hide', id: string) => void }) {
  const src = r.file ? 'Твій файл' : shortUrl(r.url)
  const working = r.status === 'queued' || r.status === 'working'
  return (
    <div className="mt-3 pt-2.5" style={{ borderTop: '.5px solid var(--line)' }}>
      <div className="flex items-center gap-2">
        <b className="min-w-0 flex-1 truncate text-[14px]">{src}{r.note ? ` · ${r.note}` : ''}</b>
        <span className="chip" style={r.status === 'ready' ? { background: 'var(--ok)', color: '#fff' } : r.status === 'gap' || r.status === 'error' ? { background: '#C9B27C', color: '#fff' } : undefined}>
          {working ? (r.status === 'queued' ? 'у черзі' : 'працюю') : r.status === 'ready' ? 'готово' : r.status === 'gap' ? 'бракує кадрів' : 'не вийшло'}
        </span>
      </div>
      {working && <div className="mt-1 text-[13px]" style={{ color: 'var(--hint)' }}>{STEP[r.step ?? ''] ?? 'Чекає своєї черги…'}</div>}
      {r.summary && <div className="mt-1 text-[13px] leading-snug" style={{ color: 'var(--hint)' }}>Що в референсі: {r.summary}{r.shots ? ` (${r.shots} кадрів за ${Math.round(r.dur ?? 0)} с)` : ''}</div>}
      {r.status === 'ready' && r.why && <div className="mt-1 text-[13px] leading-snug">{r.why}</div>}
      {r.need && <div className="mt-1 text-[13px] leading-snug">{r.status === 'ready' ? 'Щоб було ще ближче, закинь у 00_Inbox: ' : 'Бракує: '}{r.need}</div>}
      {r.status === 'gap' && <div className="mt-1 text-[12.5px] leading-snug" style={{ color: 'var(--hint)' }}>Закинь ці відео в Google Drive → Travel lab → 00_Inbox, через ~30 хв натисни «Спробувати ще».</div>}
      {r.error && <div className="mt-1 text-[13px] leading-snug">{r.error}</div>}
      <div className="mt-1.5 flex gap-3 text-[13px]">
        {r.status === 'ready' && r.draft_id && <button className="font-semibold" onClick={() => { haptic('tap'); onOpenVideo(r.draft_id!) }}>Відкрити відео ›</button>}
        {(r.status === 'gap' || r.status === 'error') && r.url && <button className="font-semibold" onClick={() => act('ref_retry', r.id)}>Спробувати ще</button>}
        {!working && <button style={{ color: 'var(--hint)' }} onClick={() => act('ref_hide', r.id)}>Прибрати</button>}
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
