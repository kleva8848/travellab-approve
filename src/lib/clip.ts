// Своє відео Іри: перевірка в апці (тривалість через <video>, розмір файлу) і пряме завантаження в Storage з прогресом.
// Перекодування в браузері не робимо (Telegram WebView на iPhone не потягне) — це робить воркер на VPS. Сервер перевіряє межі ще раз.
export const CLIP = { minSec: 3, maxSec: 15, maxMb: 50 }

export type PickedClip = { file: File; dur: number; width: number; height: number; ext: 'mov' | 'mp4'; mime: 'video/quicktime' | 'video/mp4'; preview: string }

// lim — інші межі (відео-референс: до 3 хв і 100 МБ)
export async function probeClip(file: File, lim: { minSec: number; maxSec: number; maxMb: number } = CLIP): Promise<PickedClip> {
  const CLIP_ = lim
  const name = file.name.toLowerCase()
  const mov = name.endsWith('.mov') || file.type === 'video/quicktime'
  const mp4 = name.endsWith('.mp4') || file.type === 'video/mp4'
  if (!mov && !mp4) throw new Error('Підходить відео з телефона (.mov або .mp4)')
  if (file.size > CLIP_.maxMb * 1024 * 1024) throw new Error(`Файл більший за ${CLIP_.maxMb} МБ — обріж відео у «Фото» або знімай 1080p`)
  const url = URL.createObjectURL(file)
  try {
    const v = await new Promise<HTMLVideoElement>((ok, fail) => {
      const el = document.createElement('video')
      el.preload = 'metadata'
      el.muted = true
      el.playsInline = true
      const timer = setTimeout(() => fail(new Error('Відео не відкривається — спробуй інше')), 10000)
      el.onloadedmetadata = () => { clearTimeout(timer); ok(el) }
      el.onerror = () => { clearTimeout(timer); fail(new Error('Відео не відкривається — спробуй інше')) }
      el.src = url
    })
    const dur = v.duration
    if (!Number.isFinite(dur)) throw new Error('Не вдалося визначити довжину відео')
    if (dur < CLIP_.minSec) throw new Error(`Відео коротше ${CLIP_.minSec} с — Instagram такі не приймає`)
    if (dur > CLIP_.maxSec + 0.5) throw new Error(`Відео довше ${CLIP_.maxSec} с — обріж у «Фото» на телефоні`)
    return { file, dur: Math.round(dur * 100) / 100, width: v.videoWidth, height: v.videoHeight, ext: mov && !mp4 ? 'mov' : 'mp4', mime: mov && !mp4 ? 'video/quicktime' : 'video/mp4', preview: url }
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
}

// PUT за підписаним посиланням Supabase (як putToSignedUrl у image.ts), але через XHR — потрібен прогрес для файлів до 50 МБ
export function putClip(signedUrl: string, file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((ok, fail) => {
    const form = new FormData()
    form.append('cacheControl', '3600')
    form.append('', file, file.name)
    const x = new XMLHttpRequest()
    x.open('PUT', signedUrl)
    x.setRequestHeader('x-upsert', 'false')
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)) }
    x.onload = () => (x.status >= 200 && x.status < 300 ? ok() : fail(new Error('Відео не завантажилось — перевір інтернет і спробуй ще раз')))
    x.onerror = () => fail(new Error('Відео не завантажилось — перевір інтернет і спробуй ще раз'))
    x.send(form)
  })
}
