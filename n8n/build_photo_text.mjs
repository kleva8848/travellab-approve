// node n8n/build_photo_text.mjs [dump|create|update <id>] [--test]
// «[TravelLab] Photo text (Mini App)»: Vercel (render.ts) → текст на фото поста.
// role=story (сет «Текст на фото = продовження тексту поста», 08.12): ОДИН запит на всю карусель → {cover, slides[], cover_cta}
//   як одна історія: гачок → тези поста по порядку (не опис кадру) → м'який заклик на фіналі. Слайди з текстом Іри (fixed) — не переписуються,
//   дуга будується навколо. Лінтер на виході (кліше, довжина, повтори, дубль речень поста, один заклик лише на фіналі) → одна повторна спроба з переліком проблем.
// role=cover / role=captions — старий режим (два окремі запити), лишається, поки Vercel не переключено на story.
// --test: копія з іншим вебхуком (travellab-photo-text-v2) для перевірки на реальних постах; прод не чіпає.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const CFG = {
  openai: { id: 'W0SZsbrcQTP4Dcjx', name: 'n8n_easypanel_p2p_mira' },
  webhookAuth: { id: 'mO62EQmnKHlk93GW', name: 'TravelLab Approve Webhook' },
}
let x = 0
const node = (name, type, typeVersion, parameters, extra = {}) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, type, typeVersion, position: [(x += 220), 0], parameters, ...extra })

// Правила тону — з ToV_Rules_Registry (R-010 без вигаданого, R-017 без хештегів, R-021/R-022 без реклами й «найкращий/рідкісний»)
const SYSTEM = `Ти пишеш короткий текст НА ФОТО для поста Іри Стойко (TravelLab — кураторка сімейного острівного відпочинку, Instagram / Telegram).
Поверни СТРОГО JSON: {"kicker": "...", "title": "...", "zone": "top" | "bottom"}.

title — головний рядок на фото (шрифт Jost Light):
- українською, з великої літери, 3–8 слів, до 45 знаків, без крапки в кінці;
- найсильніша КОНКРЕТНА деталь з поста (що саме там є / для кого / що відчуєш), а не загальна категорія на кшталт «готелі для дорослих»; зрозуміла без підпису;
- тільки факти з тексту поста — нічого не вигадуй (цифри, ціни, послуги — лише якщо вони є в тексті);
- спокійний тон Іри, як порада подрузі: без реклами, без «найкращий / рідкісний / мало де / унікальний / неймовірний», без знаків оклику, емодзі, хештегів і лапок;
- не повторюй дослівно перше речення посту.

kicker — дрібний рядок над заголовком (Jost Medium капсом з розрядкою): місце або готель, напр. «Мальдіви · Avani+ Fares», «Корфу · Ikos Odisia». До 32 знаків (якщо довше — лише назва готелю). Якщо в базі є готель — kicker обов'язковий. Якщо пост не про конкретне місце — порожній рядок.

zone — де на фото менше деталей і НЕМАЄ людей, облич, дітей: "top" або "bottom". Текст не має лягати на людей.`

const CAPTIONS = `Ти пишеш короткі підписи НА ФОТО каруселі Іри Стойко (TravelLab — кураторка сімейного острівного відпочинку, Instagram / Telegram).
Тобі дають текст поста і фото слайдів 2, 3, … по черзі (обкладинка вже має свій заголовок — його не повторюй).
Поверни СТРОГО JSON: {"captions": [{"title": "...", "zone": "top" | "bottom"}, ...]} — рівно стільки елементів, скільки фото, у тому ж порядку.

title — підпис саме до ЦЬОГО фото:
- українською, з великої літери, 2–6 слів, до 32 знаків, без крапки в кінці;
- що конкретно видно на фото і чим це корисно (напр. «Вілла з власним басейном», «Вечеря біля моря», «Дитячий клуб біля пляжу»);
- деталі, яких не видно на фото, — лише якщо вони є в тексті поста; нічого не вигадуй (цифри, ціни, послуги);
- підписи в каруселі різні між собою, без повторів слів-штампів;
- спокійний тон Іри: без реклами, без «найкращий / рідкісний / мало де / унікальний / неймовірний», без знаків оклику, емодзі, хештегів і лапок.

zone — де на цьому фото менше деталей і НЕМАЄ людей, облич, дітей: "top" або "bottom".`

// Правила тексту на екрані — за зразком montage-test/video_agent.py OVERLAY_RULES (текст підсилює думку поста, а не описує кадр)
const STORY = `Ти пишеш текст НА ФОТО каруселі для поста Іри Стойко (TravelLab — кураторка сімейного острівного відпочинку, Instagram / Telegram).
Карусель — це ПРОДОВЖЕННЯ тексту поста однією історією: хто гортає слайди, має коротко отримати суть поста, навіть не читаючи підпис.
Тобі дають платформу, готель / місце з бази, текст поста і N фото по черзі (номер слайда; чи це кадр з відео; чи на слайді вже є текст Іри).

Спершу для себе:
- theses — 2–6 головних думок поста в порядку тексту, кожна 3–8 слів, лише з тексту поста;
- post_cta — заклик з тексту поста дослівно (напишіть, зберігайте, звертайтесь…) або "", якщо його нема.

Дуга каруселі:
1) Слайд 1 (обкладинка) — гачок: головна думка поста через КОНКРЕТНУ деталь з тексту (що саме там є / для кого / що людина відчує).
   3–8 слів, до 45 знаків. Не назва готелю, не опис фото, не дослівно перше речення поста; без абстракцій замість деталі
   («комфорт», «враження», «перезавантаження», «атмосфера» самі по собі — це не гачок).
   НЕ починай з «Для …» — це шаблон. Ходи гачка: обіцянка відчуття, контраст, спостереження, коротке твердження.
   kicker — дрібний рядок над гачком: місце або готель з бази («Мальдіви · Avani+ Fares»), до 32 знаків; пост не про конкретне місце — "".
2) Слайди 2…N−1 — кожен несе ОДНУ тезу поста, у порядку тексту поста, коротко і своїми словами (не копія речення).
   Пріоритет — найсильніші думки поста (те, що пост доводить: для кого, чому варто, що особливого), а не дрібні деталі.
   Теза НЕ мусить описувати фото — вона не має йому суперечити. Якщо на фото видно те, про що є теза (вілла — теза про вілли,
   діти — теза про дітей, йога — теза про ритуали), став саме її на цей слайд: відповідність фото важливіша за порядок тез.
   Решту тез — у порядку тексту поста. Порядок фото не міняй.
   role "place" (нейтральний рядок з місцем з бази, напр. «Baa Atoll, Мальдіви») — лише коли тези поста вже закінчились; нічого не вигадуй.
   ЗАБОРОНЕНО описувати кадр («Вечеря біля моря», «Захід сонця серед пальм», «Басейн для відпочинку») — людина це й так бачить.
   Рядок каже, ЩО ЦЕ ДАЄ або ЧОМУ це важливо — за думкою поста.
   Тон — як у власних слайдах Іри (лише приклад тону, не копіюй): «Мальдіви, на яких не буде нудно», «Природа тут — не декорація»,
   «Острів, який вартий своєї ціни», «Щасливі діти. Щасливі батьки», «Відновлення у власному ритмі».
3) Слайд N (фінал, якщо слайдів 2 і більше) — role "cta": один м'який рядок-запрошення, що логічно випливає з думки поста.
   - У пості є свій заклик (post_cta) — відлуння тієї ж дії іншими словами: не дубль і не інша дія (пост каже «зберігайте» — не пиши «напишіть»).
   - Заклику нема — одна з формул: «Напишіть — підкажу», «Збережіть, щоб не загубити», «Напишіть, куди хочете».
     Instagram — доречні «збережіть» і «напишіть»; Telegram — краще «напишіть».
   - Заклик рівно один і лише на фіналі; на обкладинці й інших слайдах закликів нема.
Кількість: 1 слайд — лише гачок; cover_cta — короткий заклик (до 32 знаків), ЛИШЕ якщо він природно випливає з думки, інакше "".
2 слайди — гачок + заклик. 3 і більше — гачок, тези, заклик.

Слайди з текстом Іри: якщо біля слайда написано «текст Іри», цей слайд готовий — не переписуй його, поверни role "ira" з її текстом
(для обкладинки — "cover": null). Будуй дугу навколо: не повторюй її думок і слів; Іра написала обкладинку — гачок не потрібен;
Іра написала фінал — заклик не пиши, вона вже завершила.

Для всіх рядків:
- українською, з великої літери, без крапки в кінці; слайди 2…N — 2–6 слів, до 32 знаків;
- лише факти з тексту поста і бази — нічого не вигадуй (цифри, ціни, послуги, сезони, відстані);
- без першої особи про візит («я була», «мої діти», «помітила», «відкрила для себе») — навіть якщо так написано в пості;
- спокійний тон Іри, як порада подрузі: без реклами; без «рай», «мрія», «унікальний», «найкращий», «неймовірний», «ідеальний», «єдиний»,
  «мало де», «без компромісів»; без знаків оклику, емодзі, хештегів, лапок;
- слова між слайдами не повторюються (крім назви місця);
- не пиши «гортай», стрілки чи номери слайдів — їх додає дизайн.

zone — де на фото менше деталей і НЕМАЄ людей, облич, дітей: "top" або "bottom".

seen — що видно на фото слайда, 3–6 слів (для перевірки, що title не переказує кадр).

Поверни СТРОГО JSON:
{"theses": ["..."], "post_cta": "...", "cover": {"seen": "...", "kicker": "...", "title": "...", "zone": "top"},
 "slides": [{"n": 2, "seen": "...", "role": "thesis" | "place" | "cta" | "ira", "title": "...", "zone": "bottom"}], "cover_cta": ""}
slides — рівно N−1 елементів (слайди 2…N по порядку); для 1 слайда — [].`

// Лінтер тексту на фото (спільний для першої відповіді і повторної спроби). Регекси — з PostGenerator lint.js і video_agent.py OVERLAY_BAD
const LINT = String.raw`const BAD = /(?<![\p{L}])(?:раю?|мрі[яїюй]\p{L}*|унікальн\p{L}*|найкращ\p{L}*|неймовірн\p{L}*|ідеальн\p{L}*|єдин(?:ий|а|е|им|ого)|мало\s+де|без\s+компромісів|розкішн\p{L}*|чарівн\p{L}*|незабутн\p{L}*|казков\p{L}*)(?![\p{L}])|знижк|\d+\s*(?:\$|грн|usd|€)/iu;
const EXP = /(?<![\p{L}])(?:я\s+(?:була|бачила|відкрила|спробувала|перевіряла)|мо(?:я|ї|їх|єї)\s+(?:діт|донь|сім)|помітила|звернула\s+увагу|особисто|зі?\s+власного\s+досвіду|ми\s+(?:були|їздили|відпочивали))/iu;
const CTA = /(?<![\p{L}])(?:напиш\p{L}*|пиш(?:іть|и)|збереж\p{L}*|зберіга\p{L}*|підкаж\p{L}*|дірект\p{L}*|директ\p{L}*|звертай\p{L}*|питайте|запитайте|перешл\p{L}*|поділіться|забронюй\p{L}*|бронюйте)(?![\p{L}])/iu;
const STOP = new Set(['який','яка','яке','які','тільки','також','навіть','більше','дуже','можна','треба','щоб','коли','тому','якщо','своїх','свого','своєї','своїм','вашої','ваших','для','від','біля','серед','через','після','перед','разом','кожен','кожного','цього','цей','тут','там','без','вас','вам','ваш','ваша','ваше','свій','своє','своя']);
const words = (s) => String(s || '').toLowerCase().match(/[\p{L}'’ʼ-]+/gu) || [];
const stems = (s, min = 5) => words(s).filter((w) => w.length >= min && !STOP.has(w)).map((w) => w.slice(0, 5));
const clean = (s, n) => String(s || '').replace(/[«»"“”„#!]/g, '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim().slice(0, n);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const zoneOf = (z) => (z === 'top' || z === 'bottom' ? z : null);

function lintStory(out, b, fixed) {
  const n = fixed.length;
  const err = [];
  const lines = [];
  if (out.cover) {
    const t = out.cover.title;
    const w = words(t).length;
    if (!t) err.push('Обкладинка: порожній гачок');
    else {
      if (w < 3 || w > 8) err.push('Обкладинка «' + t + '»: ' + w + ' слів, треба 3–8');
      if (t.length > 45) err.push('Обкладинка «' + t + '»: ' + t.length + ' знаків, треба до 45');
      if (/^для\s/i.test(t)) err.push('Обкладинка «' + t + '»: не починай гачок з «Для…» — це шаблон');
    }
    lines.push({ k: 1, text: t, own: true, role: 'hook', seen: out.cover.seen });
  } else lines.push({ k: 1, text: fixed[0] || '', own: false });
  out.slides.forEach((s, i) => {
    const k = i + 2;
    if (s.role === 'ira') { lines.push({ k, text: s.title, own: false }); return; }
    const w = words(s.title).length;
    if (!s.title) err.push('Слайд ' + k + ': порожній рядок');
    else {
      if (w > 6) err.push('Слайд ' + k + ' «' + s.title + '»: ' + w + ' слів, треба до 6');
      if (s.title.length > 32) err.push('Слайд ' + k + ' «' + s.title + '»: ' + s.title.length + ' знаків, треба до 32');
    }
    lines.push({ k, text: s.title, own: true, role: s.role, seen: s.seen });
  });
  // Рядків-місць — не більше одного, поки є невикористані тези поста
  const places = out.slides.filter((s) => s.role === 'place').length;
  const used = out.slides.filter((s) => s.role === 'thesis').length;
  if (places > 1 && out.theses.length > used) err.push('Рядків-місць ' + places + ', а тези поста ще лишились — дай тези замість «місць»');
  if (out.cover_cta) lines.push({ k: 1, text: out.cover_cta, own: true, role: 'cta' });
  const own = lines.filter((l) => l.own && l.text);
  for (const l of own) {
    if (BAD.test(l.text)) err.push('Слайд ' + l.k + ' «' + l.text + '»: кліше / реклама');
    if (EXP.test(l.text)) err.push('Слайд ' + l.k + ' «' + l.text + '»: перша особа / вигаданий досвід (R-010)');
    if (/гортай|→|➡|свайп/i.test(l.text)) err.push('Слайд ' + l.k + ': «гортай» / стрілку додає дизайн, не пиши');
    // Переказ кадру: рядок майже збігається з тим, що модель сама бачить на фото
    const ls = [...new Set(stems(l.text, 4))];
    const vs = new Set(stems(l.seen, 4));
    if (l.role !== 'cta' && l.role !== 'place' && ls.length >= 2 && ls.filter((x) => vs.has(x)).length / ls.length >= 0.5) err.push('Слайд ' + l.k + ' «' + l.text + '»: описує кадр («' + l.seen + '») — скажи, що це дає, за думкою поста');
  }
  // Заклик: рівно один і лише на фіналі (для 1 слайда — лише в cover_cta)
  for (const l of own) {
    if (!CTA.test(l.text)) continue;
    const okPlace = (n > 1 && l.k === n) || (n === 1 && l.role === 'cta');
    if (!okPlace) err.push('Слайд ' + l.k + ' «' + l.text + '»: заклик не на фіналі — заклик лише на останньому слайді');
  }
  if (n > 1 && !fixed[n - 1]) {
    const last = own.find((l) => l.k === n);
    if (!last || !CTA.test(last.text)) err.push('Фінал (слайд ' + n + '): має бути один м\'який заклик');
  }
  // Повтори слів між слайдами (крім назви місця)
  const place = new Set(stems((b.hotel || '') + ' ' + (out.cover ? out.cover.kicker : '') + ' ' + out.slides.filter((s) => s.role === 'place').map((s) => s.title).join(' '), 4));
  const seen = new Map();
  for (const l of lines.filter((x) => x.text && x.role !== 'place')) {
    for (const st of new Set(stems(l.text))) {
      if (place.has(st)) continue;
      const prev = seen.get(st);
      if (!prev) { seen.set(st, l); continue; }
      if (prev.k !== l.k && (l.own || prev.own)) err.push('Повтор слова «' + st + '…» на слайдах ' + prev.k + ' і ' + l.k);
    }
  }
  // Схожість із реченнями поста: рядок не має бути майже дослівною копією
  const sents = String(b.text || '').split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  for (const l of own) {
    const ls = [...new Set(stems(l.text, 4))];
    if (ls.length < 4) continue;
    for (const s of sents) {
      const ss = new Set(stems(s, 4));
      if (ls.filter((x) => ss.has(x)).length / ls.length >= 0.75) { err.push('Слайд ' + l.k + ' «' + l.text + '»: майже дослівно речення поста — коротше і своїми словами'); break; }
    }
  }
  return [...new Set(err)];
}

function parseStory(raw, b) {
  let o = {};
  try { o = JSON.parse(raw); } catch (e) { o = {}; }
  const sl = (Array.isArray(b.slides) ? b.slides : []).slice(0, 10);
  const n = sl.length;
  const fixed = sl.map((s) => (s && s.fixed ? String(s.fixed) : null));
  const c = o.cover && typeof o.cover === 'object' ? o.cover : {};
  let kicker = clean(c.kicker, 80);
  if (kicker.length > 34 && kicker.includes('·')) kicker = kicker.split('·').pop().trim();
  if (kicker.length > 34) kicker = '';
  const cover = fixed[0] ? null : { kicker, title: cap(clean(c.title, 70)), zone: zoneOf(c.zone), seen: clean(c.seen, 80) };
  const list = Array.isArray(o.slides) ? o.slides : [];
  const slides = [];
  for (let i = 1; i < n; i++) {
    const x = list.find((e) => e && Number(e.n) === i + 1) || list[i - 1] || {};
    if (fixed[i]) { slides.push({ title: fixed[i], zone: zoneOf(x.zone), role: 'ira' }); continue; }
    const role = ['thesis', 'place', 'cta'].includes(x.role) ? x.role : i === n - 1 ? 'cta' : 'thesis';
    slides.push({ title: cap(clean(x.title, 48)), zone: zoneOf(x.zone), role, seen: clean(x.seen, 80) });
  }
  const cover_cta = n === 1 && !fixed[0] ? cap(clean(o.cover_cta, 40)) : '';
  // post_cta — лише якщо заклик справді є в тексті поста (модель інколи «бачить» заклик, якого нема)
  const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim();
  let post_cta = clean(o.post_cta, 200);
  if (post_cta && !norm(b.text).includes(norm(post_cta).slice(0, 20))) post_cta = '';
  const out = { cover, slides, cover_cta, theses: Array.isArray(o.theses) ? o.theses.map((t) => clean(t, 80)).slice(0, 8) : [], post_cta };
  return { out, errors: lintStory(out, b, fixed) };
}`

const prepare = `const b = $json.body || {};
const head = 'Платформа: ' + (b.platform || '') + '\\nГотель / місце з бази: ' + (b.hotel || '—') + '\\n\\nТекст поста:\\n' + String(b.text || '').slice(0, 3000);
if (b.role === 'story') {
  const sl = Array.isArray(b.slides) ? b.slides.slice(0, 10) : [];
  if (!b.text || !sl.length) throw new Error('потрібні text і slides');
  const n = sl.length;
  const content = [{ type: 'text', text: head + '\\n\\nКарусель: ' + n + ' фото (N = ' + n + '), нижче по черзі.' }];
  sl.forEach((s, i) => {
    let label = 'Слайд ' + (i + 1) + (i === 0 ? ' (обкладинка)' : '') + (n > 1 && i === n - 1 ? ' (фінал)' : '');
    if (s.video) label += ' — кадр з відео, текст стоїть на всьому кліпі';
    if (s.fixed) label += ' — текст Іри (не змінювати): «' + String(s.fixed).replace(/\\n/g, ' / ') + '»';
    content.push({ type: 'text', text: label + ':' });
    if (s.image_url) content.push({ type: 'image_url', image_url: { url: s.image_url, detail: 'low' } });
  });
  return [{ json: { body: {
    model: 'gpt-4.1', temperature: 0.5, response_format: { type: 'json_object' },
    messages: [ { role: 'system', content: ${JSON.stringify(STORY)} }, { role: 'user', content } ],
  } } }];
}
if (b.role === 'captions') {
  const urls = Array.isArray(b.image_urls) ? b.image_urls.slice(0, 9) : [];
  if (!b.text || !urls.length) throw new Error('потрібні text і image_urls');
  const content = [{ type: 'text', text: head + '\\n\\nФото слайдів (' + urls.length + ' шт.) — нижче по черзі.' }];
  urls.forEach((u, i) => { content.push({ type: 'text', text: 'Фото ' + (i + 1) + ':' }); content.push({ type: 'image_url', image_url: { url: u, detail: 'low' } }); });
  return [{ json: { body: {
    model: 'gpt-4.1', temperature: 0.5, response_format: { type: 'json_object' },
    messages: [ { role: 'system', content: ${JSON.stringify(CAPTIONS)} }, { role: 'user', content } ],
  } } }];
}
if (!b.text || !b.image_url) throw new Error('потрібні text і image_url');
return [{ json: { body: {
  model: 'gpt-4.1',
  temperature: 0.5,
  response_format: { type: 'json_object' },
  messages: [
    { role: 'system', content: ${JSON.stringify(SYSTEM)} },
    { role: 'user', content: [ { type: 'text', text: head }, { type: 'image_url', image_url: { url: b.image_url, detail: 'low' } } ] },
  ],
} } }];`

// Стара відповідь для role=cover / captions (без змін)
const parseOld = `let o = {};
try { o = JSON.parse(raw); } catch (e) { o = {}; }
if (b.role === 'captions') {
  const list = Array.isArray(o.captions) ? o.captions : [];
  return [{ json: { retry: false, out: { captions: list.map((c) => ({ title: cap(clean(c && c.title, 48)), zone: zoneOf(c && c.zone) })) } } }];
}
let title = cap(clean(o.title, 70));
let kicker = clean(o.kicker, 80);
if (kicker.length > 34 && kicker.includes('·')) kicker = kicker.split('·').pop().trim(); // задовге «Країна · Готель» → лише готель
if (kicker.length > 34) kicker = '';
return [{ json: { retry: false, out: { title, kicker, zone: zoneOf(o.zone) } } }];`

// Перша відповідь: story → розбір + лінтер; є проблеми → тіло повторного запиту (та сама розмова + перелік проблем)
const lintFirst = `${LINT}
const b = $('Webhook').first().json.body || {};
const raw = String(((($json.choices || [])[0] || {}).message || {}).content || '');
if (b.role !== 'story') {
${parseOld}
}
const r = parseStory(raw, b);
const req = $('Code - Build Request').first().json.body;
const retry = r.errors.length > 0;
const fix = 'Перевірка знайшла проблеми:\\n- ' + r.errors.join('\\n- ') + '\\nВиправ саме їх (решту лиши як є) і поверни повний JSON у тому ж форматі.';
return [{ json: {
  out: { ...r.out, lint: r.errors, attempts: 1 },
  errors: r.errors.length,
  retry,
  retryBody: retry ? { ...req, messages: [...req.messages, { role: 'assistant', content: raw }, { role: 'user', content: fix }] } : null,
} }];`

// Повторна спроба: беремо кращу з двох (менше проблем); OpenAI не відповів → перша
const lintFinal = `${LINT}
const b = $('Webhook').first().json.body || {};
const prev = $('Code - Lint Story').first().json;
const raw = String(((($json.choices || [])[0] || {}).message || {}).content || '');
if (!raw) return [{ json: { out: { ...prev.out, attempts: 2 } } }];
const r = parseStory(raw, b);
const out = r.errors.length <= prev.errors ? { ...r.out, lint: r.errors, attempts: 2 } : { ...prev.out, attempts: 2 };
return [{ json: { out } }];`

const TEST = process.argv.includes('--test')
const openai = (name, body) => node(name, 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST', url: 'https://api.openai.com/v1/chat/completions',
  authentication: 'predefinedCredentialType', nodeCredentialType: 'openAiApi',
  sendBody: true, specifyBody: 'json', jsonBody: body, options: { timeout: 60000 },
}, { credentials: { openAiApi: CFG.openai } })

const nodes = [
  node('Webhook', 'n8n-nodes-base.webhook', 2, { httpMethod: 'POST', path: TEST ? 'travellab-photo-text-v2' : 'travellab-photo-text', authentication: 'headerAuth', responseMode: 'responseNode', options: {} },
    { webhookId: TEST ? '3d9a5f12-8c47-4b1e-a6d3-tl-photo-text-v2' : '7c41d2e9-5b8a-4f36-9e1d-tl-photo-text', credentials: { httpHeaderAuth: CFG.webhookAuth } }),
  node('Code - Build Request', 'n8n-nodes-base.code', 2, { jsCode: prepare }),
  openai('HTTP - OpenAI Photo Text', '={{ JSON.stringify($json.body) }}'),
  node('Code - Lint Story', 'n8n-nodes-base.code', 2, { jsCode: lintFirst }),
  node('IF - Needs Retry', 'n8n-nodes-base.if', 2, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
      conditions: [{ id: 'retry', leftValue: '={{ $json.retry }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
      combinator: 'and',
    },
    options: {},
  }),
  { ...openai('HTTP - OpenAI Retry', '={{ JSON.stringify($json.retryBody) }}'), onError: 'continueRegularOutput' },
  node('Code - Lint Final', 'n8n-nodes-base.code', 2, { jsCode: lintFinal }),
  node('Respond - Photo Text', 'n8n-nodes-base.respondToWebhook', 1.1, { respondWith: 'json', responseBody: '={{ JSON.stringify($json.out) }}', options: {} }),
]
// Розгалуження: IF true → повторна спроба → фінальний лінтер → відповідь; IF false → одразу відповідь
const byName = Object.fromEntries(nodes.map((n) => [n.name, n]))
byName['HTTP - OpenAI Retry'].position = [byName['IF - Needs Retry'].position[0] + 220, -180]
byName['Code - Lint Final'].position = [byName['IF - Needs Retry'].position[0] + 440, -180]
byName['Respond - Photo Text'].position = [byName['IF - Needs Retry'].position[0] + 660, 0]
const to = (n) => ({ node: n, type: 'main', index: 0 })
const connections = {
  'Webhook': { main: [[to('Code - Build Request')]] },
  'Code - Build Request': { main: [[to('HTTP - OpenAI Photo Text')]] },
  'HTTP - OpenAI Photo Text': { main: [[to('Code - Lint Story')]] },
  'Code - Lint Story': { main: [[to('IF - Needs Retry')]] },
  'IF - Needs Retry': { main: [[to('HTTP - OpenAI Retry')], [to('Respond - Photo Text')]] },
  'HTTP - OpenAI Retry': { main: [[to('Code - Lint Final')]] },
  'Code - Lint Final': { main: [[to('Respond - Photo Text')]] },
}
const wf = { name: TEST ? '[TravelLab] Photo text v2 (TEST copy)' : '[TravelLab] Photo text (Mini App)', nodes, connections, settings: { executionOrder: 'v1', timezone: 'Europe/Kyiv' } }
writeFileSync(join(here, TEST ? 'photo_text.test.json' : 'photo_text.json'), JSON.stringify(wf, null, 2))

const mode = process.argv[2] || 'dump'
if (mode === 'dump') {
  console.log('dumped', nodes.length, 'nodes → n8n/photo_text.json')
} else {
  const mcp = JSON.parse(readFileSync(join(here, '..', '..', '..', '.mcp.json'), 'utf8'))
  const env = (mcp.mcpServers || mcp)['n8n-mcp'].env
  const base = env.N8N_API_URL.replace(/\/$/, '')
  const api = base.endsWith('/api/v1') ? base : base + '/api/v1'
  const headers = { 'X-N8N-API-KEY': env.N8N_API_KEY, 'Content-Type': 'application/json' }
  const url = mode === 'update' ? `${api}/workflows/${process.argv[3]}` : `${api}/workflows`
  const r = await fetch(url, { method: mode === 'update' ? 'PUT' : 'POST', headers, body: JSON.stringify(wf) })
  const t = await r.text()
  let j = null
  try { j = JSON.parse(t) } catch {}
  console.log(r.status, j ? `${j.id} ${j.name} active=${j.active}` : t.slice(0, 500))
}
