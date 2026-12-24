// Сторіз / рілс: «чисте» відео (кадри без тексту, змонтоване на Mac/VPS) + живі шари тексту і знака.
// Іра редагує шари — бачить одразу, без перемонтажу; фінальний mp4 збирає воркер з того самого плану.
// Координати — у кадрі 1080×1920 (як montage-test/stories.py), прев'ю просто масштабує.

import typography from '../../brand/typography.json'

export const VW = 1080
export const VH = 1920
export const SAFE_TOP = 250
export const SAFE_BOTTOM = VH - 340
export const GOLD = '#C9B27C'

export type LineStyle = 'hook' | 'title' | 'word' | 'num' | 'sub' | 'label'

// Шрифти — гайд Іри (brand/typography.json, 21.12.2026): заголовки Playfair Display 400 / 700, підпис і мітка Montserrat 400.
// Ключі jost / cormorant / tenor / hand лишились у старих планах — такий рядок малюється шрифтом свого стилю.
export type FontKey = 'playfair' | 'playfair-bold' | 'montserrat' | 'jost' | 'cormorant' | 'tenor' | 'hand'
export const FONT_KEYS: FontKey[] = ['playfair', 'playfair-bold', 'montserrat']

// Ті самі стилі, що в server/video_layers.ts (STYLES); font — шрифт за замовчуванням, Іра може змінити на рядку (VLine.font)
export const STYLES: Record<LineStyle, { name: string; font: FontKey; size: number; gold: boolean; gap: number; track: number; upper: boolean }> = {
  hook: { name: 'Заголовок', font: 'playfair', size: 76, gold: false, gap: 14, track: 0, upper: false },
  title: { name: 'Заголовок менший', font: 'playfair', size: 64, gold: false, gap: 12, track: 0, upper: false },
  word: { name: 'Одне слово', font: 'playfair-bold', size: 108, gold: false, gap: 10, track: 0, upper: false },
  num: { name: 'Номер', font: 'playfair', size: 110, gold: true, gap: 6, track: 0, upper: false },
  sub: { name: 'Підпис', font: 'montserrat', size: 46, gold: false, gap: 12, track: 0, upper: false },
  label: { name: 'Мітка', font: 'montserrat', size: 38, gold: true, gap: 10, track: 5, upper: true },
}
// lh — висота рядка як у Pillow ((ascent+descent)·1.08); scale — множник кегля (скрізь 1);
// script — рукописний: без розрядки й капсу. Копія — у server/video_layers.ts
type Face = keyof typeof typography.faces
const face = (k: Face) => {
  const f = typography.faces[k]
  return { name: f.name, family: `"${f.family}", ${f.family === 'Montserrat' ? 'sans-serif' : 'serif'}`, weight: f.weight, lh: typography.videoLh, scale: 1, script: false }
}
export const FONT: Record<FontKey, ReturnType<typeof face>> = Object.fromEntries(
  [...(Object.keys(typography.faces) as Face[]).map((k) => [k, face(k)]), ...Object.keys(typography.legacyFaces).map((k) => [k, face('playfair')])],
) as never
const isFace = (k: string | undefined): k is FontKey => !!k && k in typography.faces

// gold — номери слів (з 0), які золотом; у stories.py це *слово*; font — вибір Іри (немає — за стилем)
export type VLine = { text: string; style: LineStyle; gold: number[]; maxW?: number; font?: FontKey }

// Як рядок виглядає: шрифт, кегль, розрядка, капс — одне джерело для прев'ю (і копія логіки в server/video_layers.ts)
export function lineLook(l: VLine) {
  const st = STYLES[l.style]
  const f = FONT[isFace(l.font) ? l.font : st.font]
  return { f, size: Math.round(st.size * f.scale), track: f.script ? 0 : st.track, upper: !f.script && st.upper }
}
// Текст прив'язаний до кадрів (from..to), а не до секунд — Ірі простіше «на кадрі 2».
// Субтитр голосу (сет 6) — sec: [від, до] у секундах (за мовою Іри); from/to там лише для старих версій апки
export type VText = { id: string; from: number; to: number; y: number; scrim: number; lines: VLine[]; sec?: [number, number] }
export type WmKind = 'wm2' | 'wm1' | 'wm3' | 'off'
export type WmPos = 'br' | 'tr' | 'bl' | 'tl'
// src — вихідний кліп кадру для «Обрати момент»: легке прев'ю (з кропом як у кадрі) + стрічка мініатюр;
// start — звідки зараз узято кадр, span — скільки секунд оригіналу він бере (секунди кліпу). null — прев'ю ще готується
export type ShotSrc = { video: string; strip: string; dur: number; start: number; span: number }
export type Shot = { t0: number; t1: number; label: string; thumb: string; src?: ShotSrc | null }

export type VideoDraft = {
  id: string
  name: string
  format: 'stories' | 'reel'
  platform: 'instagram' | 'telegram'
  place: string
  dur: number
  video: string
  poster: string
  shots: Shot[]
  texts: VText[]
  wm: { kind: WmKind; pos: WmPos; color: 'white' | 'gold' }
  cover: number
  status: 'ready_for_review' | 'approved' | 'skipped'
  updated_at?: string
  // готове відео з текстом (SQL 019, воркер final_worker.py): є — «готово ✓», бот надіслав у чат (sent_at)
  final?: { rendered_at: string | null; sent_at: string | null } | null
  render_error?: string | null
  // чому агент обрав саме ці кадри (video_agent.py → video_drafts.auto.why): для рілсу — які слова затвердженого тексту вони ілюструють
  why?: string | null
  // 2 альтернативи гачка й фінального рядка тексту на екрані (агент, 07.12): тап → підставляє в перший / останній текст
  variants?: { hook: string[]; closing: string[] } | null
  // перемонтаж кадрів (SQL 020): queued / running — монтую, текст не правиться; done — note: що сталось з текстами; error — чому ні
  remount?: { state: RemountState; kind: RemountKind; note: string[]; error: string | null } | null
  // звук (сет 6, montage-test/music.py): музика з бібліотеки Mixkit і голос Іри з бота; voice_link — бот чекає голосове саме до цього відео
  music?: { title: string; artist: string; mood: string } | null
  voice?: { dur: number } | null
  voice_link?: string | null
  // публікація (сет 7, SQL 022): підпис до поста; рілс має ще версію без музики; dest — куди в слот:
  // channel — TG-канал автоматом, chat — Ірі в чат «виклади зараз»; delivered_at — надіслано в чат; published_at — вийшло / «✅ Виклала»
  scheduled_for?: string | null
  caption?: string
  nomusic?: boolean
  dest?: Dest
  delivered_at?: string | null
  published_at?: string | null
  // окрема обкладинка (SQL 025, сет 2): що намальовано (або що намалює воркер) + чисті кадри-кандидати для фону
  cover_spec?: CoverSpec
  cover_cands?: { t: number; url: string }[]
  // SQL 033: 'cover' — лише обкладинка для свого рілса (Іра кинула відео / фото в бот зі словом «обкладинка»);
  // cover_state — queued / running: воркер ще робить кадри; error — не вийшло (cover_error — чому)
  kind?: 'video' | 'cover'
  cover_state?: 'queued' | 'running' | 'done' | 'error' | null
  cover_error?: string | null
}
// Обкладинка: фон — чистий кадр на t с або фото з бази (media_id, сет 3), kicker — надпис зверху, title — «*золоте* слово»,
// y — висота центру тексту (1080×1920). Малює сервер (server/video_layers.ts coverJpeg) — і прев'ю, і файл у чат
export type CoverBg = { kind: 'frame'; t: number } | { kind: 'media'; media_id: string }
// font / cap (сет 6): старі поля, рендер їх ігнорує (шрифти — гайд Іри, 21.12.2026)
export type CoverSpec = { bg: CoverBg; kicker: string; title: string; y: number; wm: VideoDraft['wm']; font?: 'cormorant' | 'tenor'; cap?: 'hand' | null }
// Фото з бази для фону: here — цього місця (готель / країна), vertical — 9:16 без обрізки по боках
export type CoverMedia = { media_id: string; url: string; here: boolean; vertical: boolean }
export const COVER_Y = 1180
export const COVER_Y_MIN = 580
export const COVER_Y_MAX = 1380
export const COVER_STEP = 100
// Сітка профілю Instagram обрізає обкладинку рілс по центру: 3:4 (1080×1440) і 4:5 (1080×1350) → видимий шматок по висоті
export const GRID: Record<'3:4' | '4:5', { top: number; bottom: number }> = { '3:4': { top: 240, bottom: 1680 }, '4:5': { top: 285, bottom: 1635 } }

// «Острів, де *час* повільніший» ↔ рядок + номери золотих слів (як VLine.gold у текстах відео).
// Пробіли лишаємо як набрала — інакше в полі не поставити пробіл перед наступним словом
export function parseTitle(s: string) {
  return { text: s.replace(/\*/g, ''), gold: words(s).filter((w) => w.replace(/\*/g, '')).flatMap((w, i) => (w.startsWith('*') || w.endsWith('*') ? [i] : [])) }
}
export function fmtTitle(text: string, gold: number[]) {
  let i = -1
  return text.split(/(\s+)/).map((p) => (!p.trim() ? p : gold.includes(++i) ? `*${p}*` : p)).join('')
}
export type Dest = 'channel' | 'chat'
export type RemountKind = 'remove' | 'replace' | 'moment' | 'reorder' | 'shorter' | 'music' | 'voice' | 'novoice'
export type RemountState = 'queued' | 'running' | 'done' | 'error'
export type RemountJob = { kind: Exclude<RemountKind, 'voice'>; shot?: number; start?: number; order?: number[] }
export const MOOD: Record<string, string> = { calm: 'спокійна', romantic: 'ніжна', lounge: 'лаунж', breezy: 'легка' }
export const remounting = (d: Pick<VideoDraft, 'remount'>) => d.remount?.state === 'queued' || d.remount?.state === 'running'

// Картка на «Сьогодні»
export type VideoCard = Pick<VideoDraft, 'id' | 'name' | 'format' | 'platform' | 'place' | 'dur' | 'poster' | 'status' | 'scheduled_for' | 'dest' | 'delivered_at' | 'published_at'> & { ready?: boolean; remounting?: boolean; ref_label?: string | null }
// Слот плану, на який агент (montage-test/video_agent.py) не склав відео — бракує кадрів (SQL 021 video_slots)
export type VideoGap = { plan_id: string; scheduled_for: string; format: 'stories' | 'reel'; topic: string; need: string | null }
// Відео-референс (SQL 029, montage-test/video_refs.py): Іра кинула посилання / файл → розбір → рілс з її кадрів або «бракує»
export type VideoRef = {
  id: string; url: string | null; file: boolean; files?: number; note: string | null
  status: 'queued' | 'working' | 'ready' | 'gap' | 'error'; step: 'download' | 'analyze' | 'search' | 'build' | null
  need: string | null; error: string | null; draft_id: string | null; created_at: string
  summary: string | null; shots: number | null; dur: number | null; why: string | null; verdict: string | null
  stock?: string | null   // «N кадрів з відкритого фотобанку: …» (video_drafts.auto.found)
}
export type VideoList = { items: VideoCard[]; gaps: VideoGap[]; refs: VideoRef[] }
// Слот за Києвом: «Вт 27.10 о 19:00» (date — «Вт 27.10», time — «19:00»)
export function slotLabel(iso: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  const wd = String(p.weekday ?? '').replace(/^./, (c) => c.toUpperCase())
  return { date: `${wd} ${p.day}.${p.month}`, time: `${p.hour}:${p.minute}` }
}

// Скільки після слоту ще чекаємо відправку (n8n кожні 5 хв + рендер) — далі «час минув, виклади вручну»; як CHAT_WINDOW_MIN / grace у server/publish_plan.ts
const CHAT_WINDOW_MS = 24 * 60 * 60_000
const CHANNEL_WINDOW_MS = 60 * 60_000

// Стан публікації затвердженого відео — для бейджа на «Сьогодні» і картки в редакторі
export type PubState = 'published' | 'delivered' | 'rendering' | 'waiting' | 'sending' | 'manual'
export function pubState(v: Pick<VideoDraft, 'status' | 'scheduled_for' | 'dest' | 'delivered_at' | 'published_at'> & { ready: boolean }, now = Date.now()): PubState | null {
  if (v.published_at) return 'published'
  if (v.status !== 'approved') return null
  if (v.delivered_at) return 'delivered'
  if (!v.ready) return 'rendering'
  const at = v.scheduled_for ? Date.parse(v.scheduled_for) : NaN
  if (!Number.isFinite(at)) return 'manual'
  if (at > now) return 'waiting'
  return now - at < (v.dest === 'channel' ? CHANNEL_WINDOW_MS : CHAT_WINDOW_MS) ? 'sending' : 'manual'
}

// Те, що Іра правує і що зберігає /api/video (решта — файли й межі кадрів — з Mac)
export type VideoPlan = Pick<VideoDraft, 'texts' | 'wm' | 'cover'>
export const planOf = (d: VideoDraft): VideoPlan => ({ texts: d.texts, wm: d.wm, cover: d.cover })

export const WM: Record<Exclude<WmKind, 'off'>, { name: string; src: string; w: number; h: number }> = {
  wm2: { name: 'Коло', src: '/wm/wm2.png', w: 150, h: 150 },
  wm1: { name: 'Довгий', src: '/wm/wm1.png', w: 330, h: 110 },
  wm3: { name: 'Рукописний', src: '/wm/wm3.png', w: 225, h: 150 },
}

export function wmBox(kind: Exclude<WmKind, 'off'>, pos: WmPos) {
  const { w, h } = WM[kind]
  const x = pos === 'br' || pos === 'tr' ? VW - 70 - w : 70
  const y = pos === 'br' || pos === 'bl' ? SAFE_BOTTOM - 30 - h : SAFE_TOP + 30
  return { x, y, w, h }
}

// Коли текст видно: з початку кадру from (після переходу) до переходу на кадр to+1; субтитр голосу — за секундами
export function textTimes(d: VideoDraft, t: VText) {
  if (t.sec) return { t0: t.sec[0], t1: Math.min(d.dur, t.sec[1]) }
  const last = d.shots.length - 1
  const t0 = t.from === 0 ? 0.2 : d.shots[t.from].t0 + 0.4
  const t1 = t.to >= last ? d.dur : d.shots[t.to + 1].t0 + 0.1
  return { t0, t1 }
}

export const words = (s: string) => s.split(/\s+/).filter(Boolean)

// Відступ перед рядком: однаковий стиль — щільно, інший — gap·2 (як у stories.py)
export const lineGap = (prev: VLine | undefined, l: VLine) => (!prev ? 0 : prev.style === l.style ? 4 : STYLES[l.style].gap * 2)

let seq = 0
export const newId = () => `t${Date.now().toString(36)}${seq++}`

// ───────────── Демо (?demo=1): 3 тестові сторіз з відео Іри 22.10 (без людей у кадрі) ─────────────
const shot = (t0: number, t1: number, label: string, thumb: string): Shot => ({ t0, t1, label, thumb })
const L = (text: string, style: LineStyle, gold: number[] = [], maxW?: number): VLine => ({ text, style, gold, ...(maxW ? { maxW } : {}) })

const DEMO: VideoDraft[] = [
  {
    id: 'demo-v1', name: '3 причини повернутися', format: 'stories', platform: 'instagram', place: 'Мальдіви', dur: 12.4,
    video: '/demo/video/web_d1.mp4', poster: '/demo/video/poster_d1.jpg', cover: 1.2, status: 'ready_for_review',
    shots: [shot(0, 4.6, 'тінь пальми', '/demo/video/d1_0.jpg'), shot(4.2, 8.4, 'захід у воді', '/demo/video/d1_1.jpg'), shot(8.0, 12.4, 'з гідролітака', '/demo/video/d1_2.jpg')],
    texts: [
      { id: 'a1', from: 0, to: 2, y: 330, scrim: 0.28, lines: [L('3 причини повернутися', 'title'), L('на Мальдіви', 'label')] },
      { id: 'a2', from: 0, to: 0, y: 1100, scrim: 0.5, lines: [L('01', 'num'), L('Вода, прозоріша', 'sub'), L('за будь-який фільтр', 'sub')] },
      { id: 'a3', from: 1, to: 1, y: 1100, scrim: 0.5, lines: [L('02', 'num'), L('Захід сонця — просто у воді', 'sub', [], 760)] },
      { id: 'a4', from: 2, to: 2, y: 1100, scrim: 0.5, lines: [L('03', 'num'), L('Острови, які видно', 'sub'), L('просто з неба', 'sub')] },
    ],
    wm: { kind: 'wm2', pos: 'br', color: 'white' },
  },
  {
    id: 'demo-v2', name: 'Острів, де час повільніший', format: 'stories', platform: 'instagram', place: 'Мальдіви', dur: 8.6,
    video: '/demo/video/web_d2.mp4', poster: '/demo/video/poster_d2.jpg', cover: 2.0, status: 'ready_for_review',
    shots: [shot(0, 4.5, 'тінь пальми', '/demo/video/d2_0.jpg'), shot(4.1, 8.6, 'захід у воді', '/demo/video/d2_1.jpg')],
    texts: [
      { id: 'b1', from: 0, to: 0, y: 400, scrim: 0.36, lines: [L('Острів, де час повільніший', 'hook', [3]), L('Мальдіви', 'label')] },
      { id: 'b2', from: 1, to: 1, y: 420, scrim: 0.36, lines: [L('Іноді найкращий план —', 'sub'), L('нікуди не поспішати', 'sub')] },
    ],
    wm: { kind: 'wm2', pos: 'br', color: 'white' },
  },
  {
    id: 'demo-v3', name: 'Мальдіви — мінімал', format: 'stories', platform: 'instagram', place: 'Мальдіви', dur: 10,
    video: '/demo/video/web_d3.mp4', poster: '/demo/video/poster_d3.jpg', cover: 6.0, status: 'ready_for_review',
    shots: [shot(0, 4.8, 'з гідролітака', '/demo/video/d3_0.jpg'), shot(4.4, 10, 'тінь пальми', '/demo/video/d3_1.jpg')],
    texts: [{ id: 'c1', from: 1, to: 1, y: 820, scrim: 0.18, lines: [L('Мальдіви', 'word')] }],
    wm: { kind: 'wm2', pos: 'br', color: 'white' },
  },
  // лише обкладинка (SQL 033): Іра кинула своє відео в бот — ?demo=1&startapp=cover_c0ffee00-0000-4000-8000-000000000001; у списку не показується
  {
    id: 'c0ffee00-0000-4000-8000-000000000001', kind: 'cover', cover_state: 'done', name: 'Місце, де тиша має звук', format: 'reel', platform: 'instagram',
    place: 'Мальдіви', dur: 12.4, video: '', poster: '/demo/video/d1_1.jpg', cover: 0, status: 'ready_for_review', shots: [], texts: [],
    wm: { kind: 'wm1', pos: 'br', color: 'white' },
    cover_spec: { bg: { kind: 'frame', t: 4.2 }, kicker: 'Мальдіви', title: 'Місце, де *тиша* має звук', y: COVER_Y, wm: { kind: 'wm1', pos: 'br', color: 'white' } },
    cover_cands: [{ t: 4.2, url: '/demo/video/d1_1.jpg' }, { t: 0.8, url: '/demo/video/d1_0.jpg' }, { t: 9.1, url: '/demo/video/d1_2.jpg' }],
  },
]

// Правки в демо живуть, поки відкрита апка (повернулась до списку — нічого не загубилось)
const store = new Map(DEMO.map((d) => [d.id, structuredClone(d)]))
export const demoVideos = () => [...store.values()].filter((d) => d.status !== 'skipped' && d.kind !== 'cover').map((d, i) => ({ ...d, ready: Boolean(d.final), ref_label: i === 0 ? 'Instagram' : null }))
// демо: підпис і «✅ Виклала» живуть у тому ж сховищі
export const patchDemoVideo = (id: string, p: Partial<VideoDraft>) => { const d = store.get(id); if (d) store.set(id, { ...d, ...p }) }
export const demoVideo = (id: string) => structuredClone(store.get(id) ?? DEMO[0])
export const saveDemoVideo = (d: VideoDraft) => void store.set(d.id, structuredClone(d))
export const demoVideoRefs: VideoRef[] = [
  { id: 'demo-ref-1', url: 'https://www.instagram.com/reel/demo/', file: false, note: null, status: 'gap', step: null, error: null, draft_id: null,
    created_at: '2026-12-07T10:00:00Z', summary: 'Рум-тур по віллі над водою: від входу до тераси з басейном, гачок — плашка зверху на першому кадрі.',
    shots: 11, dur: 61, why: null, verdict: 'gap', need: 'спальня вілли: ліжко, світло, 2–3 відео по 5–10 с; тераса з басейном над морем, ходьба з камерою, 5–10 с' },
  { id: 'demo-ref-2', url: 'https://www.instagram.com/reel/abc/', file: false, note: 'Мальдіви', status: 'queued', step: null, error: null, draft_id: null,
    created_at: new Date(Date.now() - 20_000).toISOString(), summary: null, shots: null, dur: null, why: null, verdict: null, need: null },
  { id: 'demo-ref-3', url: null, file: true, files: 4, note: null, status: 'working', step: 'analyze', error: null, draft_id: null,
    created_at: new Date(Date.now() - 95_000).toISOString(), summary: null, shots: null, dur: null, why: null, verdict: null, need: null },
  { id: 'demo-ref-4', url: 'https://www.tiktok.com/@a/video/1', file: false, note: null, status: 'working', step: 'build', error: null, draft_id: null,
    created_at: new Date(Date.now() - 170_000).toISOString(), summary: null, shots: null, dur: null, why: null, verdict: null, need: null },
  { id: 'demo-ref-5', url: 'https://www.instagram.com/reel/ok/', file: false, note: null, status: 'ready', step: null, error: null, draft_id: DEMO[0].id,
    created_at: '2026-12-08T10:00:00Z', summary: 'Один довгий план з будівлею під небом.', shots: 2, dur: 10, why: 'Взяли прийом: довгий кадр і короткий деталь-кадр.', verdict: 'ok', need: null, stock: '2 кадри з відкритого фотобанку: яхта з дрона, снорклінг.' },
  { id: 'demo-ref-6', url: 'https://www.youtube.com/shorts/x', file: false, note: null, status: 'error', step: null, draft_id: null, need: null,
    error: 'YouTube не віддав відео за посиланням. Збережи відео на телефон і надішли сам файл.',
    created_at: '2026-12-08T09:00:00Z', summary: null, shots: null, dur: null, why: null, verdict: null },
]
export const demoVideoGaps: VideoGap[] = [
  { plan_id: 'demo-gap', scheduled_for: '2026-10-31', format: 'stories', topic: 'Пара з приводом · сторіз', need: 'кадри одного місця, що пасують темі — 2–3 відео по 5–15 с' },
]
