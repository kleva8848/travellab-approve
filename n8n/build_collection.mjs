// node n8n/build_collection.mjs [dump | create | update <buildId> <photosId> | test-create | test-update <buildId> <photosId>]
// Сет K (19.12.2026, дизайн vault Agents/01_Content_Agent/Collection_Post_Set_K_Design_2026-12-19.md): пост-підбірка в Instagram.
//
// 1) «[TravelLab] Collection Build (sub)» — кличе WF-055 (роутер, коли Іра голосом/текстом просить підбірку) з {story_id, chat_id, at}.
//    Замок story_queue (kind=collection, new → used) → фото на кожен пункт: свої Іри (hotel_id / destination) + знайдені агентом раніше →
//    бракує до 4 → агент фото (2) → обкладинка + сітки 2×2 (render_params.collection, рендер — апка server/collection.ts) →
//    content_plan IG feed_carousel (pillar collection) → Post Generator form 'collection' (підпис) → tl_add_version → Ірі «Готово ✨».
// 2) «[TravelLab] Collection Photos (sub)» — агент пошуку фото під ОДИН пункт підбірки (безкоштовний бонус Влада для Іри):
//    готель → gpt-4.1-mini з вебпошуком знаходить офіційний сайт і сторінки галереї → картинки зі сторінок;
//    напрямок → Pixabay (лише якщо є credential «Pixabay API»). Кандидати качаємо самі (перевірка типу/розміру) → gpt-4.1-mini (vision)
//    обирає до need різних кадрів без людей/логотипів → Storage post-media/found/… → media (FND-…, hotel_id NULL, destination = назва пункту,
//    source hotel_site | pixabay, quality agent_found, джерело в description). hotel_id NULL навмисно: знайдені фото йдуть лише в підбірки,
//    не змішуються з бібліотекою Іри для звичайних постів (tl_pick_media_ranked бере за hotel_id). Instagram не скрейпимо.
// Прод (19.12): Build aQ7nPpjkyw7VJep9, Photos iQJL9LRtJl7G8Xmw. Тест: G1If4sPjJ6LQVMGX / 0UV2H7DGlTq4CL0u, генератор-копія xJ2mj6ro4Q4YI5u3 (вимкнені).
// Pixabay: TL_PIXABAY_CRED_ID=<id credential> node n8n/build_collection.mjs update aQ7nPpjkyw7VJep9 — і далі activate (публікація).
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RULES_JS } from './ira_rules.mjs'
import { URLJS, NAME_JS, SIBLINGS_JS, SRC_JS, POOL_JS as POOL_SHARED, T2, USED_JS, COLL_REPEAT_JS, usedPlansUrl, mediaAllUrl, hashBody } from './photo_shared.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const mode = process.argv[2] || 'dump'
const isTest = mode.startsWith('test-')
const CFG = {
  supabase: { id: 'oj5JHcgmtpi0FPHx', name: 'Travel Lab Test' },
  telegram: { id: process.env.TL_TG_CRED_ID || 'n0IdHhMlzZgnnc7K', name: 'TravelLab Ira Bot' },
  openai: { id: 'W0SZsbrcQTP4Dcjx', name: 'n8n_easypanel_p2p_mira' },
  // Pixabay (Query Auth: key=<ключ>, ID QaOnWSBTAHKV8egE) — заводить Влад; без нього напрямки беруть лише фото Іри з бази
  pixabay: { id: process.env.TL_PIXABAY_CRED_ID || 'QaOnWSBTAHKV8egE', name: 'Pixabay API' },
  // T2: виклик апки (відбитки фото) — той самий X-TL-Secret, що в автопублікації
  webhookAuth: { id: 'mO62EQmnKHlk93GW', name: 'TravelLab Approve Webhook' },
  generatorId: isTest ? (process.env.TL_TEST_GENERATOR_ID || 'xJ2mj6ro4Q4YI5u3') : 'VZk3w2jPwXFexId2',
  photosId: process.argv[4] || process.env.TL_COLLECTION_PHOTOS_ID || (isTest ? '0UV2H7DGlTq4CL0u' : 'iQJL9LRtJl7G8Xmw'),
}
const sb = { supabaseApi: CFG.supabase }
const tgc = { credentials: { telegramApi: CFG.telegram } }
const node = (name, type, typeVersion, x, parameters, extra = {}) => {
  const { y = 0, ...rest } = extra
  return { id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, type, typeVersion, position: [x, y], parameters, ...rest }
}
const Y = 200
const code = (name, x, jsCode, extra = {}) => node(name, 'n8n-nodes-base.code', 2, x, { jsCode }, { executeOnce: true, ...extra })
const codeEach = (name, x, jsCode, extra = {}) => node(name, 'n8n-nodes-base.code', 2, x, { mode: 'runOnceForEachItem', jsCode }, extra)
const getAll = (name, x, table, filterString, extra = {}) =>
  node(name, 'n8n-nodes-base.supabase', 1, x, {
    operation: 'getAll', tableId: table, returnAll: true, ...(filterString ? { filterType: 'string', filterString } : {}),
  }, { credentials: sb, alwaysOutputData: true, executeOnce: true, onError: 'continueRegularOutput', ...extra })
const rest = (name, x, method, url, body, extra = {}) => {
  const { prefer = 'return=minimal', ...r } = extra
  return node(name, 'n8n-nodes-base.httpRequest', 4.2, x, {
    method, url, authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
    sendHeaders: true, headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Prefer', value: prefer }] },
    ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}),
    options: { response: { response: { fullResponse: true, neverError: true } } },
  }, { credentials: sb, onError: 'continueRegularOutput', ...r })
}
const openai = (name, x, body, extra = {}) => node(name, 'n8n-nodes-base.httpRequest', 4.2, x, {
  method: 'POST', url: 'https://api.openai.com/v1/responses', authentication: 'predefinedCredentialType', nodeCredentialType: 'openAiApi',
  sendBody: true, specifyBody: 'json', jsonBody: body,
  options: { timeout: 120000, response: { response: { fullResponse: true, neverError: true } } },
}, { credentials: { openAiApi: CFG.openai }, onError: 'continueRegularOutput', ...extra })
const ifNode = (name, x, leftValue, extra = {}) => node(name, 'n8n-nodes-base.if', 2.2, x, {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, combinator: 'and',
    conditions: [{ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), leftValue, rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }] },
  options: {},
}, extra)
const tgButton = (name, x, src, extra = {}) => node(name, 'n8n-nodes-base.telegram', 1.2, x, {
  chatId: `={{ $('${src}').first().json.chat_id }}`, text: `={{ $('${src}').first().json.text }}`, replyMarkup: 'inlineKeyboard',
  inlineKeyboard: { rows: [{ row: { buttons: [{ text: `={{ $('${src}').first().json.button }}`, additionalFields: { web_app: { url: `={{ $('${src}').first().json.url }}` } } }] } }] },
  additionalFields: { appendAttribution: false, disable_web_page_preview: true },
}, { ...tgc, onError: 'continueRegularOutput', executeOnce: true, ...extra })
const tgText = (name, x, chat, text, extra = {}) => node(name, 'n8n-nodes-base.telegram', 1.2, x, {
  chatId: chat, text, additionalFields: { appendAttribution: false, disable_web_page_preview: true },
}, { ...tgc, onError: 'continueRegularOutput', executeOnce: true, ...extra })
const to = (...names) => ({ main: [names.map((n) => ({ node: n, type: 'main', index: 0 }))] })
const branches = (t, f) => ({ main: [t ? [{ node: t, type: 'main', index: 0 }] : [], f ? [{ node: f, type: 'main', index: 0 }] : []] })
// T2: апка рахує відбитки нових фото (media.phash / dup_of). Збій / стара апка → підбір іде далі за media_id
const hashNode = (name, x, extra = {}) => node(name, 'n8n-nodes-base.httpRequest', 4.2, x, {
  method: 'POST', url: "={{ $('Code - Config').first().json.mini_app_url + '/api/publish' }}", authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
  sendBody: true, specifyBody: 'json', jsonBody: hashBody, options: { timeout: 70000, response: { response: { fullResponse: true, neverError: true } } },
}, { credentials: { httpHeaderAuth: CFG.webhookAuth }, onError: 'continueRegularOutput', executeOnce: true, ...extra })

// ═══════════════════════ 2) Collection Photos (sub) ═══════════════════════
// Вхід: { key, name, country, city?, place, kind?: hotel|place|theme, q_en?, must?: [..], siblings?: [назви], need, supabase_url,
//        exclude: [url…], exclude_hosts?: [домен…], website? }  (K4: kind/q_en/must/siblings/exclude_hosts — від WF-071; WF-069 дає place/city/siblings)
// Вихід: { key, name, need, added: [media_id], hosts: [домен], note }
const P_JOB = "$('Code - Job').first().json"

const pJob = `// Один пункт → що шукаємо (готель / напрямок / тема)
const j = $('Execute Workflow Trigger').first().json;
const need = Math.max(0, Math.min(5, Number(j.need) || 0));
const kind = ['hotel', 'place', 'theme'].includes(j.kind) ? j.kind : (j.place ? 'place' : 'hotel');
const arr = (x) => Array.isArray(x) ? x.filter(Boolean).map(String) : [];
return [{ json: { ...j, need, kind, place: kind !== 'hotel', siblings: arr(j.siblings), exclude: arr(j.exclude), exclude_hosts: arr(j.exclude_hosts), must: arr(j.must), go: need > 0 } }];`

const pSitePrompt = `={{ JSON.stringify({
  model: 'gpt-4.1-mini',
  tools: [{ type: 'web_search_preview' }],
  input: 'Знайди ОФІЦІЙНИЙ сайт готелю «' + $json.name + '»' + ([$json.city, $json.country].filter(Boolean).length ? ' (' + [$json.city, $json.country].filter(Boolean).join(', ') + ')' : '') +
    ' — сайт самого готелю або сторінку САМЕ цього готелю на сайті бренду (Marriott, Iberostar, Meliá, Ikos…). НЕ Booking/TripAdvisor/Expedia/агрегатори/Instagram/Pinterest. ' +
    'Увага: на одному курорті бувають різні готелі зі схожими назвами (напр. The Westin Resort Costa Navarino і W Costa Navarino) — потрібні сторінки, де в заголовку саме цей готель.' +
    (($json.siblings || []).length ? ' Сусіди, яких НЕ брати: ' + $json.siblings.join(', ') + '.' : '') +
    (($json.exclude_hosts || []).length ? ' НЕ пропонуй сайти ' + $json.exclude_hosts.join(', ') + ' — там виявився інший готель.' : '') +
    ($json.website ? ' Відомий сайт готелю: ' + $json.website + '.' : '') +
    ' Поверни СТРОГО JSON без тексту навколо: {"site": "https://… головна офіційного сайту або сторінка готелю на сайті бренду, або null", "pages": ["до 3 URL сторінок цього ж сайту з фото САМЕ цього готелю: gallery / photos / rooms / villas / dining / spa"], "name_en": "офіційна назва готелю латиницею"}. Якщо офіційного сайту не знайшов — {"site": null, "pages": [], "name_en": null}.'
}) }}`

const pSitePages = `// Відповідь пошуку → сторінки офіційного сайту (той самий домен), до 3 + головна; домени, де Іра сказала «не той готель», — геть
const r = $input.first().json;
const job = ${P_JOB};
let txt = '';
try { for (const o of (r.body && r.body.output) || []) for (const c of o.content || []) if (c.type === 'output_text') txt += c.text; } catch (e) {}
let p = {};
try { const m = txt.match(/\\{[\\s\\S]*\\}/); p = m ? JSON.parse(m[0]) : {}; } catch (e) { p = {}; }
const BAD = /booking\\.|tripadvisor|expedia|agoda|hotels\\.com|instagram|facebook|pinterest|kayak|trivago|google\\./i;
${URLJS}
const blocked = (u) => (job.exclude_hosts || []).some(h => host(u) === h || host(u).endsWith('.' + h));
const site = typeof p.site === 'string' && /^https?:\\/\\//.test(p.site) && !BAD.test(p.site) && !blocked(p.site) ? p.site : null;
const root = site ? host(site).split('.').slice(-2).join('.') : '';
const pages = [...new Set([...(Array.isArray(p.pages) ? p.pages : []), site].filter(u => typeof u === 'string' && /^https?:\\/\\//.test(u) && !BAD.test(u) && !blocked(u) && root && host(u).endsWith(root)))].slice(0, 4);
const name_en = typeof p.name_en === 'string' && p.name_en.trim() ? p.name_en.trim() : null;
if (!pages.length) return [{ json: { skip: true, site: null, name_en, note: 'не знайшов офіційний сайт готелю', detail: 'search HTTP ' + r.statusCode } }];
return pages.map(u => ({ json: { url: u, site, name_en } }));`

// K4: кандидати лише зі сторінок, де в title / og:title / h1 точна назва готелю, а в тексті — країна чи курорт;
// картинки з назвою сусіднього готелю в адресі або alt — геть
const pExtract = `// HTML сторінок → перевірка «це саме той готель» → кандидати-фото (великі jpg/webp); логотипи, іконки, svg, мініатюри — геть
${URLJS}
${NAME_JS}
const pages = $('Code - Site Pages').all().map(i => i.json);
const res = $input.all().map(i => i.json);
const job = ${P_JOB};
const nameEn = (pages[0] || {}).name_en || '';
const vname = /[а-яіїєґ]/i.test(job.name) && nameEn ? nameEn : job.name;
const sibs = job.siblings || [];
// той самий кадр у різних розмірах / обрізках (WordPress: photo-800x450.jpg, photo-scaled.jpg, photo.jpg.webp) — один ключ
const imgKey = (u) => String(u).split('?')[0].replace(/\\.(jpe?g|png)\\.webp$/i, '.$1').replace(/-scaled(?=\\.\\w+$)/i, '').replace(/(-\\d{2,4}x\\d{2,4})+(?=\\.\\w+$)/, '');
const seen = new Set((job.exclude || []).map(imgKey));
const out = [], bad = [], okPages = [], blocked = [];
const BAD = /logo|icon|favicon|sprite|avatar|badge|award|tripadvisor|map|plan|placeholder|blank|pixel|\\.svg|\\.gif|-150x|-300x|thumb|_xs|_sm\\b/i;
const strip = (s) => String(s || '').replace(/<script[\\s\\S]*?<\\/script>/gi, ' ').replace(/<style[\\s\\S]*?<\\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;|&apos;/g, "'").replace(/&[a-z]+;/g, ' ').replace(/\\s+/g, ' ').trim();
const add = (u, base, page, alt) => {
  if (!u) return;
  u = String(u).trim().replace(/&amp;/g, '&');
  if (u.startsWith('data:')) return;
  u = absUrl(u, base); if (!u) return;
  if (!/^https?:/.test(u) || BAD.test(u) || !/\\.(jpe?g|webp|png)(\\?|$)|\\/image|format=(jpe?g|webp)|imgix|cloudinary|ctfassets/i.test(u)) return;
  if (siblingHit(u + ' ' + (alt || ''), sibs, vname)) return;
  // той самий кадр у різних розмірах (WordPress: photo-800x450.jpg / photo.jpg) — один кандидат
  const key = imgKey(u);
  if (seen.has(key) || seen.has(u)) return;
  seen.add(key);
  out.push({ url: u, source_url: page, origin: 'hotel_site', credit: null, alt: String(alt || '').slice(0, 120) });
};
res.forEach((r, i) => {
  const page = (pages[i] || {}).url;
  if (!page) return;
  const html = typeof r.body === 'string' ? r.body : typeof r.data === 'string' ? r.data : '';
  if (!html || r.statusCode >= 400 || /access denied|attention required|just a moment|request blocked/i.test(html.slice(0, 4000))) { blocked.push(host(page)); bad.push(host(page) + ': HTTP ' + (r.statusCode || '?')); return; }
  const title = strip((html.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i) || [])[1]);
  const ogt = (html.match(/<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i) || [])[1] || '';
  const h1 = strip((html.match(/<h1[^>]*>([\\s\\S]*?)<\\/h1>/i) || [])[1]);
  const head = [title, ogt, h1].join(' | ');
  if (!nameIn(head, vname)) { bad.push(host(page) + ': у заголовку «' + head.slice(0, 70) + '» немає «' + vname + '»'); return; }
  if (!placeIn(head + ' ' + strip(html.slice(0, 600000)), job.country, job.city)) { bad.push(host(page) + ': на сторінці немає країни / курорту'); return; }
  okPages.push(page);
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*content=["']([^"']+)["']/gi)) add(m[1], page, page, '');
  for (const m of html.matchAll(/<(?:img|source)\\b[^>]*>/gi)) {
    const tag = m[0];
    const alt = (tag.match(/\\balt=["']([^"']*)["']/i) || [])[1] || '';
    const ss = (tag.match(/(?:data-srcset|srcset)=["']([^"']+)["']/i) || [])[1];
    if (ss) {
      const best = ss.split(',').map(s => s.trim().split(/\\s+/)).map(([u, w]) => ({ u, w: parseInt(w) || 0 })).sort((a, b) => b.w - a.w)[0];
      if (best && (best.w === 0 || best.w >= 900)) add(best.u, page, page, alt);
    }
    const src = (tag.match(/\\b(?:data-src|data-lazy-src|src)=["']([^"']+)["']/i) || [])[1];
    if (src) add(src, page, page, alt);
  }
  for (const m of html.matchAll(/background-image:\\s*url\\(['"]?([^'")]+)['"]?\\)/gi)) add(m[1], page, page, '');
  // галереї, що вантажить JS: будь-які абсолютні адреси jpg/webp у тексті сторінки (у т.ч. екрановані в JSON https:\\/\\/)
  for (const m of html.matchAll(/https?:(?:\\\\?\\/){2}[^"'\\s()<>]+?\\.(?:jpe?g|webp)(?:\\?[^"'\\s()<>]*)?/gi)) add(m[0].replace(/\\\\\\//g, '/'), page, page, '');
});
// кадри, у чиїй адресі / alt є назва САМЕ цього готелю (Ikos-Odisia_…), — першими; загальнобрендові (Ikos-Resorts_…) — після
const own = (c) => { const t = nameTokens(vname).filter(w => w.length >= 4); return t.length > 0 && t.every(w => fold(c.url + ' ' + (c.alt || '')).includes(w)); };
const cands = [...out.filter(own), ...out.filter(c => !own(c))].slice(0, 14);
const note = okPages.length ? 'на сайті готелю не знайшов великих фото' : blocked.length && blocked.length === pages.length ? 'офіційний сайт (' + blocked[0] + ') не пускає автоматичний пошук' : 'на офіційному сайті не знайшов сторінку саме цього готелю';
if (!cands.length) return [{ json: { skip: true, verified: okPages.length, note, detail: bad.slice(0, 3).join('; ') } }];
return cands.map(c => ({ json: c }));`

const pPixabayUrl = `={{ 'https://pixabay.com/api/?image_type=photo&min_width=1000&safesearch=true&per_page=60&q=' + encodeURIComponent($json.q) }}`

const pPlaceEnPrompt = `={{ JSON.stringify({
  model: 'gpt-4.1-mini',
  input: 'Pixabay не розуміє українську. ' + ($json.kind === 'theme'
      ? 'Тема поста: «' + $json.name + '»' + ($json.country ? ' (' + $json.country + ')' : '') + ($json.q_en ? ', підказка: ' + $json.q_en : '') + '. Дай англійський запит для стокових travel-фото на цю тему: предмет + місце, 2–4 слова (напр. «safari Tanzania»).'
      : 'Місце: «' + $json.name + '»' + ($json.country && $json.country !== $json.name ? ' (' + $json.country + ')' : '') + '. Дай англійську назву для пошуку стокових travel-фото — ЛИШЕ назва (1–3 слова, напр. «Mauritius», «Sri Lanka», «Zanzibar»), без слів beach/nature/travel.') +
    ($json.kind === 'theme'
      ? ' І must — 2–6 КОНКРЕТНИХ англійських слів (нижній регістр) про ПРЕДМЕТ теми, з яких хоч одне буде в тегах правильного фото (для китових акул: whale shark, whaleshark; для сафарі: safari, elephant, lion, giraffe, zebra). БЕЗ загальних слів (ocean, sea, water, underwater, nature, travel, beach, landscape, animal) і без назв місць.'
      : ' І must — 2–6 англійських слів у нижньому регістрі: назва місця, острова, країни (хоч одне з них буде в тегах правильного фото).') +
    (($json.must || []).length ? ' Підказка для must: ' + $json.must.join(', ') + '.' : '') +
    ' Поверни СТРОГО JSON: {"q": "english query", "must": ["word"]}'
}) }}`

const pPlaceQuery = `// Англійський запит + обовʼязкові теги для стоку (модель не відповіла → підказки від WF-071 або назва як є)
const job = ${P_JOB};
const r = $input.first().json;
let txt = '';
try { for (const o of (r.body && r.body.output) || []) for (const c of o.content || []) if (c.type === 'output_text') txt += c.text; } catch (e) {}
let p = {};
try { const m = txt.match(/\\{[\\s\\S]*\\}/); p = m ? JSON.parse(m[0]) : {}; } catch (e) { p = {}; }
let q = String(p.q || job.q_en || '').trim();
if (!q) q = String(job.name || '') + (job.country && job.country !== job.name ? ' ' + job.country : '') + ' travel';
// must від Place EN (конкретні слова предмета / місця); загальні слова не рахуються; немає — підказки від WF-071
const GEN = new Set(['ocean', 'sea', 'water', 'underwater', 'nature', 'travel', 'beach', 'landscape', 'animal', 'animals', 'wildlife', 'tropical', 'island', 'holiday', 'vacation', 'sky', 'sunset', 'tourism']);
const clean = (a) => [...new Set((Array.isArray(a) ? a : []).map(w => String(w).toLowerCase().trim()).filter(w => w.length >= 3 && !GEN.has(w)))];
const must = (clean(p.must).length ? clean(p.must) : clean(job.must)).slice(0, 10);
return [{ json: { ...job, q, must } }];`

const pPixabayCands = `// Pixabay → кандидати (largeImageURL), автор у credit; K4: лише кадри, де в тегах є місце / тема (must)
${NAME_JS}
const r = $input.first().json;
const qj = $('Code - Place Query').first().json;
const seen = new Set(qj.exclude || []);
const must = (qj.must || []).map(fold).filter(Boolean);
const all = (r.body && Array.isArray(r.body.hits) ? r.body.hits : []).filter(p => p && p.largeImageURL && !seen.has(p.pageURL));
// тема: тег предмета обовʼязковий, кадри з більшою кількістю збігів — першими; місце: тег місця
const hits = (p) => { const t = ' ' + fold(p.tags) + ' '; return must.filter(w => t.includes(fold(w))).length; };
const photos = must.length ? all.map(p => ({ p, n: hits(p) })).filter(x => x.n > 0).sort((a, b) => b.n - a.n).map(x => x.p) : all;
if (!photos.length) return [{ json: { skip: true, note: all.length ? 'у фотостоку немає кадрів саме з цього місця' : 'фотосток нічого не дав', detail: 'Pixabay ' + (r.statusCode || '?') + ' «' + qj.q + '», hits ' + all.length + ', must ' + (qj.must || []).slice(0, 6).join('/') } }];
return photos.slice(0, 16).map(p => ({ json: { url: p.largeImageURL, source_url: p.pageURL, origin: 'pixabay', credit: p.user ? 'Фото: ' + p.user + ' / Pixabay' : 'Pixabay' } }));`

// K4 запасне джерело (рішення Влада 20.12 — варіант A): Openverse (Wikimedia Commons + Flickr CC), лише CC0 / Public Domain / CC BY
// (ND і SA не беремо — текст на фото = зміна кадру). Без ключа: ~10 пошуків на день — вистачає, бо це третя спроба.
const pOvQuery = `// Сайт / Pixabay не дали → запит до Openverse
const job = ${P_JOB};
let pq = null; try { pq = $('Code - Place Query').first().json; } catch (e) { pq = null; }
let nameEn = ''; try { nameEn = ($('Code - Site Pages').first().json || {}).name_en || ''; } catch (e) {}
const vname = job.kind === 'hotel' ? (/[а-яіїєґ]/i.test(job.name) && nameEn ? nameEn : job.name) : job.name;
const q = job.kind === 'hotel' ? vname : (pq && pq.q) || job.q_en || job.name;
const must = job.kind === 'hotel' ? [] : ((pq && pq.must) || job.must || []);
const notes = [];
for (const n of ['Code - Site Pages', 'Code - Site Cands', 'Code - Pixabay Cands']) { try { const j = $(n).first().json; if (j && j.skip && j.note) notes.push(j.note); } catch (e) {} }
return [{ json: { q, must, vname, prev_note: notes.join('; ') } }];`

const pOvUrl = `={{ 'https://api.openverse.org/v1/images/?license=by,cc0,pdm&mature=false&page_size=20&q=' + encodeURIComponent($json.q) }}`

const pOvCands = `// Openverse → кандидати; готель: назва в заголовку / тегах фото і не сусід; місце / тема: тег must
${URLJS}
${NAME_JS}
const r = $input.first().json;
const qj = $('Code - OV Query').first().json;
const job = ${P_JOB};
const seen = new Set((job.exclude || []).map(u => String(u).split('?')[0]));
const LIC = { by: 'CC BY', cc0: 'CC0', pdm: 'Public Domain' };
const rs = r.body && Array.isArray(r.body.results) ? r.body.results : [];
const ok = rs.filter(x => x && x.url && !seen.has(String(x.url).split('?')[0]) && !seen.has(String(x.foreign_landing_url || '')) && (!x.width || x.width >= 900)
    && !(job.exclude_hosts || []).includes(host(x.foreign_landing_url)) && LIC[x.license])
  .filter(x => {
    const t = (x.title || '') + ' ' + (x.tags || []).map(g => g && g.name).join(' ');
    if (job.kind === 'hotel') return nameIn(t, qj.vname) && !siblingHit(t, job.siblings, qj.vname);
    const must = (qj.must || []).map(fold).filter(Boolean);
    return must.length ? must.some(w => fold(t).includes(w)) : nameIn(t, job.name);
  });
const why = r.statusCode === 429 ? 'відкритий фотобанк на сьогодні вичерпав ліміт' : 'у відкритих фотобанках теж нема';
if (!ok.length) return [{ json: { skip: true, note: (qj.prev_note ? qj.prev_note + '; ' : '') + why, detail: 'Openverse ' + r.statusCode + ' «' + qj.q + '», results ' + rs.length } }];
return ok.slice(0, 12).map(x => ({ json: { url: x.url, source_url: x.foreign_landing_url, origin: 'openverse',
  credit: 'Фото: ' + String(x.creator || 'автор невідомий').slice(0, 60) + ' / ' + LIC[x.license] + (x.license_version && x.license !== 'pdm' ? ' ' + x.license_version : '') + ' · джерело ' + host(x.foreign_landing_url) } }));`

// Кандидати качаємо самі: бачимо тип і розмір, а OpenAI отримує лише ті URL, що реально віддають картинку
const pValid = `// Скачані кандидати → лише справжні фото 60 КБ … 12 МБ
const c = $('Code - Cands').all().map(i => i.json);
const out = [];
$input.all().forEach((it, i) => {
  const b = it.binary && it.binary.data;
  const meta = c[i] || {};
  if (!b || !meta.url) return;
  const mime = String(b.mimeType || '');
  const size = Number(b.fileSize ? String(b.fileSize).replace(/[^\\d.]/g, '') * (/mb/i.test(String(b.fileSize)) ? 1048576 : /kb/i.test(String(b.fileSize)) ? 1024 : 1) : 0);
  if (!/^image\\/(jpeg|jpg|webp|png)/i.test(mime)) return;
  if (size && (size < 60 * 1024 || size > 12 * 1048576)) return;
  out.push({ json: { ...meta, mime, idx: i }, binary: { data: b } });
});
if (!out.length) return [{ json: { skip: true, note: 'знайдені фото не вдалось завантажити' } }];
return out.slice(0, 16);`

// K4: vision не лише обирає гарні кадри, а й відкидає явно чужі (інший бренд / місто / клімат / не тема). Сумнів → не брати.
const pVisionBody = `={{ JSON.stringify((() => {
  const job = ${P_JOB};
  let nameEn = ''; try { nameEn = ($('Code - Site Pages').first().json || {}).name_en || ''; } catch (e) {}
  const vname = job.kind === 'hotel' && /[а-яіїєґ]/i.test(job.name) && nameEn ? nameEn : job.name;
  const where = [job.city, job.country].filter(Boolean).join(', ');
  const what = job.kind === 'hotel' ? 'готель «' + vname + '»' : job.kind === 'theme' ? 'тема «' + job.name + '»' : 'напрямок / місце «' + job.name + '»';
  const c = $input.all().map(i => i.json);
  const content = [{ type: 'input_text', text: 'Це кандидати у фото для Instagram-поста luxury travel-агенції. Потрібно: ' + what + (where ? ' (' + where + ')' : '') + '. ' +
    'Обери до ' + job.need + ' НАЙКРАЩИХ і РІЗНИХ кадрів (' + (job.kind === 'theme' ? 'на кожному — САМ предмет теми, буквально (тема «китові акули» → китова акула, а не інша риба чи просто море)' : 'номер/вілла, басейн чи пляж, вид, ресторан чи деталь інтерʼєру') + '). НЕ бери: логотипи, текст чи банери, карти, плани, колажі, фотомонтажі, ілюстрації, 3D / AI-рендери, сюрреалістичні кадри, акваріуми, зоопарки, вольєри (для travel — лише в природі), кадри з людьми на передньому плані (персонал, гості, обличчя), розмиті, дублікати. ' +
    'ПЕРЕВІРКА МІСЦЯ: кожен обраний кадр має узгоджуватися з тим, що потрібно (клімат, рослинність, ландшафт, архітектура, вивіски). Відкинь (reject) кадри з вивіскою чи логотипом ІНШОГО готелю або бренду, місто, сніг / гори / ліс, що не пасують цьому місцю, кадри не на тему.' +
    ((job.siblings || []).length ? ' Особливо НЕ бери кадри сусідніх готелів: ' + job.siblings.join(', ') + '.' : '') +
    ' Якщо сумніваєшся, що кадр звідти, — НЕ бери. Номер фото — з підпису «Фото N» перед ним. Поверни СТРОГО JSON: {"pick": [{"i": 0, "scene": "одне слово: room, pool, beach, view, dining, spa, exterior, detail, nature або wildlife"}], "reject": [{"i": 3, "why": "коротко"}]}. Якщо жоден не підходить — {"pick": [], "reject": [...]}.' }];
  c.forEach((x, i) => { content.push({ type: 'input_text', text: 'Фото ' + i + ':' }); content.push({ type: 'input_image', image_url: x.url, detail: 'low' }); });
  return { model: 'gpt-4.1-mini', input: [{ role: 'user', content }] };
})()) }}`

const pPick = `// Вибір моделі → до need фото з бінарником. K4: модель не відповіла → НІЧОГО не вставляємо (без перевірки кадри не беремо)
const job = ${P_JOB};
const v = $input.first().json;
const cands = $('Code - Valid Photos').all();
let txt = '';
try { for (const o of (v.body && v.body.output) || []) for (const c of o.content || []) if (c.type === 'output_text') txt += c.text; } catch (e) {}
let pick = null, rej = [];
try { const m = txt.match(/\\{[\\s\\S]*\\}/); const o = m ? JSON.parse(m[0]) : {}; pick = Array.isArray(o.pick) ? o.pick : null; rej = Array.isArray(o.reject) ? o.reject : []; } catch (e) { pick = null; }
if (!pick) return [{ json: { skip: true, note: 'перевірка кадрів не відповіла — нічого не вставляю', detail: 'vision HTTP ' + v.statusCode } }];
const rejected = new Set(rej.map(x => x && x.i));
const chosen = pick.filter(p => p && Number.isInteger(p.i) && cands[p.i] && !rejected.has(p.i)).slice(0, job.need);
const h = (s) => { let x = 2166136261; for (const ch of String(s)) { x ^= ch.codePointAt(0); x = Math.imul(x, 16777619) >>> 0; } return x.toString(16).padStart(8, '0'); };
const slug = String(job.name || 'item').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
if (!chosen.length) return [{ json: { skip: true, note: 'знайдені кадри не пройшли перевірку (схоже, не те місце)', detail: rej.slice(0, 3).map(x => x && x.why).filter(Boolean).join('; ').slice(0, 200) } }];
return chosen.map(p => {
  const c = cands[p.i];
  const ext = /webp/i.test(c.json.mime) ? 'webp' : /png/i.test(c.json.mime) ? 'png' : 'jpg';
  const id = h(c.json.url) + h(job.name);
  return { json: { ...c.json, scene: String(p.scene || '').split('|')[0].trim() || null, vision: true, rejected: rej.length, media_id: 'FND-' + id.slice(0, 12), path: 'found/' + slug + '/' + id.slice(0, 12) + '.' + ext }, binary: c.binary };
});`

const pRows = `// Завантажені файли → рядки media (FND-…, hotel_id NULL, destination = назва пункту / теми). Домен джерела — у description
const job = ${P_JOB};
const items = $('Code - Pick Photos').all().map(i => i.json);
const up = $input.all().map(i => i.json);
const now = new Date().toISOString();
${URLJS}
const rows = [];
items.forEach((x, i) => {
  const r = up[i] || {};
  if (!(r.statusCode >= 200 && r.statusCode < 300)) return;
  // media_source_check: лише ira_personal | hotel_presskit (ERR-050) — знайдене агентом = hotel_presskit, звідки саме — у description
  const pre = x.origin === 'pixabay' ? (x.credit || 'Pixabay') : x.origin === 'openverse' ? (x.credit || 'Openverse') : 'Сайт готелю ' + host(x.source_url);
  const url = x.origin === 'hotel_site' ? x.url : (x.source_url || x.url);
  let d = pre + ' · знайдено агентом · ' + url;
  if (d.length > 400) d = pre.slice(0, Math.max(30, 380 - url.length)) + ' · ' + url;
  rows.push({ media_id: x.media_id, hotel_id: null, type: 'photo', source: 'hotel_presskit', quality: 'agent_found', storage_path: x.path, synced_at: now,
    destination: String(job.name).slice(0, 120), usage_count: 0, tags: x.scene ? [x.scene] : [], description: d.slice(0, 400) });
});
return [{ json: { rows, failed: items.length - rows.length } }];`

const pOut = `// Підсумок агента: що додано, з яких доменів, а якщо нічого — чому
${URLJS}
const job = $('Execute Workflow Trigger').first().json;
let added = [];
try { const r = $('HTTP - Insert Media').first().json; if (r.statusCode >= 200 && r.statusCode < 300 && Array.isArray(r.body)) added = r.body.map(x => x.media_id); } catch (e) {}
const hosts = [];
if (added.length) try { for (const x of $('Code - Pick Photos').all().map(i => i.json)) { if (x.skip) continue; const h = x.origin === 'pixabay' ? 'pixabay.com' : host(x.source_url); if (h && !hosts.includes(h)) hosts.push(h); } } catch (e) {}
const notes = [], details = [];
for (const n of ['Code - Job', 'Code - Site Pages', 'Code - Site Cands', 'Code - Pixabay Cands', 'Code - OV Cands', 'Code - Valid Photos', 'Code - Pick Photos']) {
  try { const j = $(n).first().json; if (j && j.skip && j.note && !notes.some(x => x.includes(j.note))) notes.push(j.note); if (j && j.skip && j.detail) details.push(j.detail); } catch (e) {}
}
// OV Cands уже містить попередні причини — не дублюємо
const note = added.length ? '' : (notes.filter((x, i) => !notes.some((y, k) => k !== i && y.includes(x) && y.length > x.length)).join('; ') || 'нічого не знайшов');
return [{ json: { key: job.key, name: job.name, need: Number(job.need) || 0, added, hosts, note, detail: details.join(' | ').slice(0, 500) } }];`

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36'
const photosNodes = [
  node('Execute Workflow Trigger', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, 0, { inputSource: 'passthrough' }),
  code('Code - Job', 220, pJob),
  ifNode('IF - Go?', 440, '={{ $json.go }}'),
  ifNode('IF - Place?', 660, '={{ $json.place }}'),
  // готель: офіційний сайт → сторінки (перевірка назви) → картинки
  openai('OpenAI - Find Site', 880, pSitePrompt, { executeOnce: true, y: Y }),
  code('Code - Site Pages', 1100, pSitePages, { y: Y }),
  ifNode('IF - Pages?', 1320, '={{ !$json.skip }}', { y: Y }),
  node('HTTP - Fetch Page', 'n8n-nodes-base.httpRequest', 4.2, 1540, {
    method: 'GET', url: '={{ $json.url }}', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'User-Agent', value: UA }, { name: 'Accept', value: 'text/html' }] },
    options: { timeout: 20000, redirect: { redirect: { maxRedirects: 5 } }, response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } } },
  }, { onError: 'continueRegularOutput', y: Y }),
  code('Code - Site Cands', 1760, pExtract, { executeOnce: false, y: Y }),
  // напрямок / тема: Pixabay
  openai('OpenAI - Place EN', 770, pPlaceEnPrompt, { executeOnce: true, y: -Y }),
  code('Code - Place Query', 825, pPlaceQuery, { y: -Y }),
  node('HTTP - Pixabay Search', 'n8n-nodes-base.httpRequest', 4.2, 880, {
    method: 'GET', url: pPixabayUrl, authentication: 'genericCredentialType', genericAuthType: 'httpQueryAuth',
    options: { timeout: 20000, response: { response: { fullResponse: true, neverError: true } } },
  }, { credentials: { httpQueryAuth: CFG.pixabay }, onError: 'continueRegularOutput', executeOnce: true, y: -Y }),
  code('Code - Pixabay Cands', 1100, pPixabayCands, { y: -Y }),
  ifNode('IF - Candidates?', 1980, '={{ !$json.skip }}'),
  // запасне джерело: Openverse
  code('Code - OV Query', 1980, pOvQuery, { y: 2 * Y }),
  node('HTTP - Openverse', 'n8n-nodes-base.httpRequest', 4.2, 2090, {
    method: 'GET', url: pOvUrl, sendHeaders: true, headerParameters: { parameters: [{ name: 'User-Agent', value: 'TravelLabPhotoAgent/1.0' }] },
    options: { timeout: 20000, response: { response: { fullResponse: true, neverError: true } } },
  }, { onError: 'continueRegularOutput', executeOnce: true, y: 2 * Y }),
  code('Code - OV Cands', 2200, pOvCands, { y: 2 * Y }),
  ifNode('IF - OV?', 2310, '={{ !$json.skip }}', { y: 2 * Y }),
  // спільне: кандидати (сайт / Pixabay / Openverse) → скачати → перевірити → vision → Storage → media
  code('Code - Cands', 2420, `return $input.all();`, { executeOnce: false }),
  node('HTTP - Download', 'n8n-nodes-base.httpRequest', 4.2, 2640, {
    method: 'GET', url: '={{ $json.url }}', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'User-Agent', value: UA }] },
    options: { timeout: 30000, response: { response: { responseFormat: 'file', outputPropertyName: 'data' } } },
  }, { onError: 'continueRegularOutput' }),
  code('Code - Valid Photos', 2860, pValid, { executeOnce: false }),
  ifNode('IF - Valid?', 3080, '={{ !$json.skip }}'),
  openai('OpenAI - Pick Photos', 3300, pVisionBody, { executeOnce: true }),
  code('Code - Pick Photos', 3520, pPick),
  ifNode('IF - Picked?', 3740, '={{ !$json.skip }}'),
  node('HTTP - Upload', 'n8n-nodes-base.httpRequest', 4.2, 3960, {
    method: 'POST', url: `={{ ${P_JOB}.supabase_url }}/storage/v1/object/post-media/{{ $json.path }}`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
    sendHeaders: true, headerParameters: { parameters: [{ name: 'x-upsert', value: 'true' }, { name: 'Content-Type', value: '={{ $json.mime }}' }] },
    sendBody: true, contentType: 'binaryData', inputDataFieldName: 'data',
    options: { timeout: 60000, response: { response: { fullResponse: true, neverError: true } } },
  }, { credentials: sb, onError: 'continueRegularOutput' }),
  code('Code - Media Rows', 4180, pRows, { executeOnce: false }),
  rest('HTTP - Insert Media', 4400, 'POST', `={{ ${P_JOB}.supabase_url }}/rest/v1/media?on_conflict=media_id`,
    '={{ JSON.stringify($json.rows) }}', { prefer: 'resolution=merge-duplicates,return=representation', executeOnce: true }),
  code('Code - Photos Out', 4620, pOut, { y: Y / 2 }),
]
const photosConn = {
  'Execute Workflow Trigger': to('Code - Job'),
  'Code - Job': to('IF - Go?'),
  'IF - Go?': branches('IF - Place?', 'Code - Photos Out'),
  'IF - Place?': branches('OpenAI - Place EN', 'OpenAI - Find Site'),
  'OpenAI - Place EN': to('Code - Place Query'),
  'Code - Place Query': to('HTTP - Pixabay Search'),
  'HTTP - Pixabay Search': to('Code - Pixabay Cands'),
  'Code - Pixabay Cands': to('IF - Candidates?'),
  'OpenAI - Find Site': to('Code - Site Pages'),
  'Code - Site Pages': to('IF - Pages?'),
  'IF - Pages?': branches('HTTP - Fetch Page', 'Code - OV Query'),
  'HTTP - Fetch Page': to('Code - Site Cands'),
  'Code - Site Cands': to('IF - Candidates?'),
  'IF - Candidates?': branches('Code - Cands', 'Code - OV Query'),
  'Code - OV Query': to('HTTP - Openverse'),
  'HTTP - Openverse': to('Code - OV Cands'),
  'Code - OV Cands': to('IF - OV?'),
  'IF - OV?': branches('Code - Cands', 'Code - Photos Out'),
  'Code - Cands': to('HTTP - Download'),
  'HTTP - Download': to('Code - Valid Photos'),
  'Code - Valid Photos': to('IF - Valid?'),
  'IF - Valid?': branches('OpenAI - Pick Photos', 'Code - Photos Out'),
  'OpenAI - Pick Photos': to('Code - Pick Photos'),
  'Code - Pick Photos': to('IF - Picked?'),
  'IF - Picked?': branches('HTTP - Upload', 'Code - Photos Out'),
  'HTTP - Upload': to('Code - Media Rows'),
  'Code - Media Rows': to('HTTP - Insert Media'),
  'HTTP - Insert Media': to('Code - Photos Out'),
}

// ═══════════════════════ 1) Collection Build (sub) ═══════════════════════
const POOL_JS = POOL_SHARED
// Вхід: { story_id, chat_id, at: {date, time} | null, quiet }
const config = `// Налаштування + що прийшло від роутера
const s = {};
for (const x of $('Supabase - Get Settings').all().map(i => i.json)) if (x && x.key) s[x.key] = x.value;
const inp = $('Execute Workflow Trigger').first().json || {};
const base = String(s.mini_app_url || '').replace(/\\/$/, '');
// тестова копія: слот далеко в майбутньому (і наприкінці skipped), щоб тест не зʼявився в апці Іри
return [{ json: { story_id: inp.story_id || null, chat_id: String(inp.chat_id || s.ira_chat_id || ''), at: ${isTest ? "{ date: '2027-06-30', time: '19:00' }" : 'inp.at || null'}, quiet: !!inp.quiet,
  supabase_url: String(s.supabase_url || '').replace(/\\/$/, ''), mini_app_url: base, admin_chat_id: String(s.admin_chat_id || ''), slot_times: s.slot_times || null } }];`

const C = "$('Code - Config').first().json"

const planPhotos = `// Пункти підбірки → скільки ВІЛЬНИХ фото вже є (свої Іри + знайдені агентом раніше) → кому шукати.
// T2: «вільне» = його кадр (photo_key) не стоїть в іншому пості в роботі й не публікувався за REPEAT_DAYS; та сама підбірка вже є → стоп.
${POOL_JS}
${NAME_JS}
${SIBLINGS_JS}
${USED_JS}
${COLL_REPEAT_JS}
const c = ${C};
const st = $('HTTP - Lock Collection').first().json.body[0];
const col = st.collection || {};
const hotels = Object.fromEntries($('Supabase - Get Hotels').all().map(i => i.json).filter(h => h && h.hotel_id).map(h => [h.hotel_id, h]));
const mb = ($('HTTP - Get Media').first().json || {}).body;
if (!Array.isArray(mb)) throw new Error('media: ' + JSON.stringify(mb).slice(0, 200));
const media = mb.filter(m => m && m.storage_path);
const byId = Object.fromEntries(media.map(m => [m.media_id, m]));
const ub = ($('HTTP - Get Used').first().json || {}).body;
const plans = Array.isArray(ub) ? ub : [];
const used = usedKeys(plans, byId, { plan_id: null, platform: 'instagram' });
const items = (Array.isArray(col.items) ? col.items : []).slice(0, 9).map((x, i) => {
  const h = x.hotel_id ? hotels[x.hotel_id] || null : null;
  const name = h ? h.name : String(x.name || '').trim();
  return { key: 'i' + i, name, said: x.name, hotel_id: h ? h.hotel_id : null, place: !!x.place, country: h ? h.country : (x.place ? null : (PLACE.find(([k]) => norm(x.name).includes(k)) || [])[1] || null), city: h ? h.city || null : null,
    website: h ? h.website || null : null, words: x.words || null };
});
// T2 (в): та сама підбірка вже в роботі / нещодавно опублікована → не робимо другу
const similar = similarCollections(items, plans, hotels, { plan_id: null });
const same = similar.find(x => x.same) || null;
const freeKeys = (it) => [...new Set(poolFor(it, media, hotels).map(photoKey).filter(k => !used.has(k)))];
const jobs = same ? [] : items.map((it, i) => {
  const have = freeKeys(it).length;
  const want = i === 0 ? 5 : 4; // перший пункт дає ще й обкладинку
  // K4: сусіди = готелі того ж курорту з бази + інші готелі цієї підбірки (щоб Westin не взяв кадри W)
  const siblings = it.place ? [] : [...new Set([...siblingsOf(it.name, it.city, hotels), ...items.filter(o => o !== it && !o.place).map(o => o.name)])].slice(0, 10);
  return { key: it.key, name: it.name, country: it.country, city: it.city, website: it.website, place: it.place, kind: it.place ? 'place' : 'hotel', siblings,
    need: Math.max(0, want - have), have, supabase_url: c.supabase_url,
    exclude: media.filter(m => m.destination && norm(m.destination) === norm(it.name)).map(m => (String(m.description || '').match(/https?:\\/\\/\\S+$/) || [''])[0]).filter(Boolean) };
}).filter(j => j.need > 0);
return [{ json: { items, jobs, need_any: jobs.length > 0, theme: col.theme || st.title || null, ask: st.ask || null, story: st, same, similar: similar.slice(0, 3), used_n: used.size, plans_n: plans.length } }];`

const jobsOut = `return $('Code - Plan Photos').first().json.jobs.map(j => ({ json: j }));`

const assemble = `// Фото по пунктах → обкладинка + сітки, слот у плані, вхід генератора.
// T2: кадр (photo_key) у підбірці лише раз і не з інших постів; пункт без фото → прибрати (менше MIN_ITEMS → не робимо); дубль НІКОЛИ.
${POOL_JS}
${SRC_JS}
${USED_JS}
const c = ${C};
const P = $('Code - Plan Photos').first().json;
if (P.same) return [{ json: { stop: 'repeat', story_id: P.story.id, same: P.same } }];
let media = [];
let after = null;
try { after = $('HTTP - Get Media (after)').first().json; } catch (e) { after = null; }
media = ((after && after.statusCode === 200 && Array.isArray(after.body) ? after : $('HTTP - Get Media').first().json).body || []).filter(m => m && m.storage_path);
const hotels = Object.fromEntries($('Supabase - Get Hotels').all().map(i => i.json).filter(h => h && h.hotel_id).map(h => [h.hotel_id, h]));
let report = [];
try { report = $('Execute - Collection Photos').all().map(i => i.json); } catch (e) { report = []; }
const byId0 = Object.fromEntries(media.map(m => [m.media_id, m]));
const ub = ($('HTTP - Get Used').first().json || {}).body;
const busy = usedKeys(Array.isArray(ub) ? ub : [], byId0, { plan_id: null, platform: 'instagram' });
const taken = new Set(); // ключі кадрів, що вже стоять у цій підбірці
const free = (m) => { const k = photoKey(m); return !taken.has(k) && !busy.has(k); };
// різні сцени: спершу свої фото Іри, потім знайдені; за першим тегом не повторюємось, поки є вибір
const choose = (it, n) => {
  const all = poolFor(it, media, hotels).filter(free);
  const out = [], keys = new Set(), scenes = new Set();
  const put = (m) => { const k = photoKey(m); if (out.length < n && !keys.has(k)) { out.push(m); keys.add(k); return true; } return false; };
  // готель: різні сцени за першим тегом; напрямок: порядок poolFor (різні готелі по черзі)
  if (!it.place) for (const m of all) { const sc = (m.tags || [])[0] || m.media_id; if (!scenes.has(sc) && put(m)) scenes.add(sc); }
  for (const m of all) put(m);
  out.forEach(m => taken.add(photoKey(m)));
  return out;
};
let items = P.items;
let coverPick = items.length ? choose(items[0], 1)[0] || null : null;
let slides = items.map(it => ({ name: it.name, place: it.place, hotel_id: it.hotel_id, media_ids: choose(it, 4).map(m => m.media_id) }));
// T2 (а): пункти без жодного перевіреного фото
const why = (s) => { const r = report.find(x => x && x.name === s.name); return r && r.note ? r.note : ''; };
const emptyOnes = slides.filter(s => !s.media_ids.length).map(s => ({ name: s.name, why: why(s) }));
let dropped = [];
if (emptyOnes.length && T2.EMPTY_ITEM === 'drop') {
  const keep = slides.map((s, i) => s.media_ids.length > 0);
  if (keep.filter(Boolean).length < T2.MIN_ITEMS) {
    return [{ json: { stop: 'hold', story_id: P.story.id, missing: emptyOnes, ok_names: slides.filter(s => s.media_ids.length).map(s => s.name) } }];
  }
  dropped = emptyOnes;
  items = items.filter((it, i) => keep[i]);
  slides = slides.filter((s, i) => keep[i]);
}
// обкладинки нема (перший пункт без вільних фото) → ще одне вільне фото будь-якого пункту → або останнє з найбагатшої сітки (≥ 2). Не повтор.
if (!coverPick) for (const it of items) { coverPick = choose(it, 1)[0] || null; if (coverPick) break; }
if (!coverPick) {
  const rich = slides.reduce((b, s, k) => (s.media_ids.length > slides[b].media_ids.length ? k : b), 0);
  if (slides[rich] && slides[rich].media_ids.length >= 2) coverPick = byId0[slides[rich].media_ids.pop()] || null;
}
const coverId = coverPick ? coverPick.media_id : null;
// тема на обкладинці: без числа на початку («три флагманські…» / «топ-5…») — велика цифра вже скаже скільки
const theme = String(P.theme || 'Підбірка').replace(/^\\s*(топ[- ]?)?(\\d+|два|дві|три|чотири|пʼять|п'ять|шість|сім|вісім|девʼять|дев'ять)\\s+/i, '').trim();
// T2: пунктів стало менше → узгодити перше слово з цифрою (5 готелів → 3 готелі); інші цифри в темі — Ірі перевірити обкладинку
const FORMS = [['готель', 'готелі', 'готелів'], ['острів', 'острови', 'островів'], ['напрямок', 'напрямки', 'напрямків'], ['курорт', 'курорти', 'курортів'], ['резорт', 'резорти', 'резортів'],
  ['місце', 'місця', 'місць'], ['країна', 'країни', 'країн'], ['вілла', 'вілли', 'вілл'], ['локація', 'локації', 'локацій'], ['hotel', 'hotels', 'hotels'], ['resort', 'resorts', 'resorts']];
const plural = (n) => (n % 10 === 1 && n % 100 !== 11) ? 0 : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)) ? 1 : 2;
const agree = (t, n) => t.replace(/^([A-Za-zА-Яа-яІіЇїЄєҐґʼ']+)/, (w) => { const f = FORMS.find(x => x.some(y => y === w.toLowerCase())); if (!f) return w; const r = f[plural(n)]; return w[0] === w[0].toUpperCase() ? r[0].toUpperCase() + r.slice(1) : r; });
const coverTitle = dropped.length ? agree(theme, slides.length) : theme;
const themeDigits = dropped.length && /\d/.test(coverTitle);
const byId = Object.fromEntries(media.map(m => [m.media_id, m]));
// K4: біля кожного пункту з фото агента — домен джерела; пункти без жодного фото — з причиною від агента
const foundNames = slides.map(s => {
  const f = s.media_ids.map(id => byId[id]).filter(m => m && m.quality === 'agent_found');
  if (!f.length) return null;
  const hs = [...new Set(f.map(srcHost).filter(Boolean))];
  return s.name + ' — ' + (hs.join(', ') || 'сайт') + ' (' + f.length + ')';
}).filter(Boolean);
const empty = slides.filter(s => !s.media_ids.length).map(s => s.name + (why(s) ? ' (' + why(s) + ')' : ''));
const droppedText = dropped.map(d => d.name + (d.why ? ' — ' + d.why : ''));
// T2 (в): частково схожі підбірки — кадри вже взяті інші, Ірі про це рядок
const similarText = (P.similar || []).filter(x => !x.same).map(x => ({ ...x, common: x.common.filter(n => items.some(it => it.name === n)) })).filter(x => x.common.length).slice(0, 1)
  .map(x => '«' + x.title + '» (' + x.date + '): збігаються ' + x.common.join(', ') + ' — кадри взяв інші');
const thin = slides.filter(s => s.media_ids.length > 0 && s.media_ids.length < 4).map(s => s.name + ' (' + s.media_ids.length + ')');
const nodata = items.filter(it => !it.words && !(it.hotel_id && hotels[it.hotel_id] && hotels[it.hotel_id].key_detail)).map(it => it.name);
const collection = { v: 1, cover: { media_id: coverId, num: slides.length, title: coverTitle, sub: null }, slides: slides.map(s => ({ name: s.name, place: s.place, media_ids: s.media_ids })) };
const media_ids = [coverId, ...slides.map(s => s.media_ids[0] || null)].filter(Boolean);
// дата: з її слів (at від роутера), інакше сьогодні в IG-час (після 21:00 → завтра)
const Z = { zone: 'Europe/Kyiv' };
const now = DateTime.now().setZone('Europe/Kyiv');
let times = c.slot_times; if (typeof times === 'string') { try { times = JSON.parse(times); } catch (e) { times = {}; } }
const def = /^([01]\\d|2[0-3]):[0-5]\\d$/.test(String((times || {}).instagram || '')) ? String(times.instagram) : '19:00';
let d = now, time = def;
if (c.at && c.at.date) { d = DateTime.fromISO(c.at.date, Z); time = c.at.time || def; }
else if (now.hour >= 21) d = now.plus({ days: 1 });
else { let e = now.plus({ minutes: 60 }); if (e.minute || e.second) e = e.startOf('hour').plus({ hours: 1 }); if (e.toFormat('HH:mm') > def && e.hasSame(now, 'day')) time = e.toFormat('HH:mm'); }
const date = d.toFormat('yyyy-MM-dd');
const days = Math.round(d.startOf('day').diff(now.startOf('day'), 'days').days);
const WD = ['понеділок', 'вівторок', 'середу', 'четвер', 'пʼятницю', 'суботу', 'неділю'];
const when_text = (days <= 0 ? 'на сьогодні' : days === 1 ? 'на завтра' : 'на ' + WD[d.weekday - 1]) + ', ' + d.toFormat('dd.MM') + ' о ' + time;
const plan_row = { day: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'][d.weekday - 1], platform: 'instagram', slot_type: 'feed_carousel', pillar: 'collection',
  tour_id: null, hotel_id: null, story_id: P.story.id, pair_key: null, note: null, status: 'draft',
  week_start: d.startOf('week').toFormat('yyyy-MM-dd'), scheduled_for: date, slot_time: time, review_status: 'generating' };
const gen_items = items.map(it => {
  const h = it.hotel_id ? hotels[it.hotel_id] : null;
  return { name: it.name, place: it.place, country: it.country, words: it.words, visited: !!(h && h.ira_visited),
    hotel: h ? { key_detail: h.key_detail || null, who_for: h.who_for || null, caveat: h.caveat || null, ira_visited: !!h.ira_visited, ira_notes: h.ira_notes || null } : null };
});
return [{ json: { plan_row, collection, media_ids, gen_items, theme: P.theme, ask: P.ask, when_text, date_label: d.toFormat('dd.MM'),
  found_names: foundNames, empty, dropped: droppedText, theme_digits: themeDigits, similar: similarText, thin, nodata, photo_report: report, slides_count: slides.length + 1 } }];`

const genInput = `// Вхід Post Generator: форма collection (сет K), Instagram-карусель
${RULES_JS}
const A = $('Code - Assemble').first().json;
const plan = $('HTTP - Insert Plan').first().json.body[0];
const rules = pickIraRules($('Supabase - Get Rules').all().map(i => i.json).filter(j => j && j.id), plan);
return [{ json: applyIraRules({
  mode: 'initial', form: 'collection',
  slot: { day: plan.day, platform: 'instagram', slot_type: 'feed_carousel', pillar: 'collection', note: '' },
  week_parity: 'odd', tour: null, hotel: null, story: null,
  collection: { theme: A.theme, ask: A.ask, items: A.gen_items },
  fewshot: [], passthrough: { content_plan_id: plan.id }
}, rules) }];`

const genParse = `// Підпис від генератора → версія з фото підбірки (render_params.collection)
const g = $json || {};
const A = $('Code - Assemble').first().json;
const plan = $('HTTP - Insert Plan').first().json.body[0];
const ok = !!(g.status && g.status !== 'failed' && g.text);
const lintErr = g.lint_errors || [];
const notes = [];
if (A.found_names.length) notes.push('📷 Фото від агента (у бібліотеці не було): ' + A.found_names.join('; ') + '. Глянь, чи пасують; якщо ні — напиши коментарем «<назва> — не той готель»');
if ((A.empty || []).length) notes.push('Без перевірених фото, слайд темний: ' + A.empty.join('; ') + ' — в апці на цьому слайді: «Знайти фото» або «+ Свої фото»');
if ((A.dropped || []).length) notes.push('Не ввійшли в підбірку, бо немає перевірених фото: ' + A.dropped.join('; ') + '. Підставляти фото іншого готелю не став. Якщо хочеш їх тут — надішли свої фото цих готелів і напиши Владу, він перезбере');
if ((A.similar || []).length) notes.push('Схожа підбірка вже є: ' + A.similar.join('; '));
if (A.theme_digits) notes.push('Пунктів тепер ' + A.collection.cover.num + ' — глянь обкладинку: у темі лишились цифри з твого запиту');
if (A.thin.length) notes.push('Мало фото (у дужках скільки є): ' + A.thin.join(', ') + ' — в апці тапни фото в сітці: «Інша фотка» / «+ Свої фото» (правки Іри 22.12)');
if (A.nodata.length) notes.push('Про ' + A.nodata.join(', ') + ' немає фактів у базі — допиши коментарем, що сказати');
return [{ json: { _ok: ok, _error: ok ? '' : String(g.error || g.status || 'генератор не повернув текст').slice(0, 300), plan_id: plan.id, notes,
  rpc: ok ? { p_content_plan_id: plan.id, p_text: g.text, p_trigger: 'initial', p_expected_version_no: 0,
    p_hooks: Array.isArray(g.hooks) && g.hooks.length ? g.hooks : null, p_form: 'collection', p_key_idea: g.key_idea || null,
    p_media_ids: A.media_ids.length ? A.media_ids : null, p_render_params: { collection: A.collection, wm: 'wm1' },
    p_model: 'gpt-4.1', p_prompt_version: 'PRMPT-011 v5 · collection (сет K)',
    p_lint: lintErr.length || notes.length ? { errors: lintErr, attempts: g.attempts || null, notes } : null,
    p_missing_facts: [], p_review_status: 'ready_for_review' } : null } }];`

const result = `// Готово → Ірі «Готово ✨» з кнопкою на пост; ні → відкат (слот skipped, підбірка назад у чергу) + Владу
const c = ${C};
const A = (() => { try { return $('Code - Assemble').first().json; } catch (e) { return {}; } })();
const prev = $prevNode.name;
let planId = null;
try { const b = $('HTTP - Insert Plan').first().json.body; planId = Array.isArray(b) && b[0] ? b[0].id : null; } catch (e) {}
const msg = (j) => String((j.body && (j.body.message || j.body.code)) || (j.error && j.error.message) || ('HTTP ' + j.statusCode)).slice(0, 300);
let ok = false, note = '';
if (prev === 'IF - Plan Created?') note = 'слот не створився: ' + msg($json);
else if (prev === 'IF - Generated?') note = $json._error || 'генератор не повернув текст';
else { ok = $json.statusCode >= 200 && $json.statusCode < 300; if (!ok) note = 'версія не записалась: ' + msg($json); }
const st = $('Code - Plan Photos').first().json.story || {};
// T2: пунктів поменшало → у повідомленні нова цифра й тема з обкладинки
const title = (A.dropped || []).length && A.collection ? A.collection.cover.num + ' ' + A.collection.cover.title : (A.theme || st.title || 'підбірка');
const sl = Number(A.slides_count) || 0;
const slWord = (sl % 10 === 1 && sl % 100 !== 11) ? 'слайд' : (sl % 10 >= 2 && sl % 10 <= 4 && (sl % 100 < 10 || sl % 100 >= 20)) ? 'слайди' : 'слайдів';
const url = planId && c.mini_app_url ? c.mini_app_url + '/?startapp=post_' + planId : c.mini_app_url;
let notes = [];
try { notes = $('Code - Gen Parse').first().json.notes || []; } catch (e) {}
if (ok) return [{ json: { ok: true, chat_id: c.chat_id, url, button: '👀 Глянути підбірку',
  text: 'Готово ✨ Підбірка «' + title + '» — ' + (sl || '') + ' ' + slWord + ' для Instagram ' + (A.when_text || '') + '.' + (notes.length ? '\\n\\n' + notes.map(n => '• ' + n).join('\\n') : '') + '\\n\\nГлянь і затверди в апці.' } }];
return [{ json: { ok: false, plan_id: planId, story_id: st.id || c.story_id, supabase_url: c.supabase_url, admin_chat_id: c.admin_chat_id,
  admin_text: '⚠️ Підбірка «' + title + '» не вийшла: ' + note + (planId ? '\\nслот ' + planId : ''),
  chat_id: c.chat_id, url: c.mini_app_url, button: 'Відкрити TravelLab',
  text: 'Не вийшло зробити підбірку «' + title + '» 🙈 Вона збережена — Влад подивиться.' } }];`

// T2: підбірку не робимо — та сама вже є (repeat) або після прибирання пунктів без фото лишилось < MIN_ITEMS (hold, черга назад у new)
const stopMsg = `const c = ${C};
const A = $('Code - Assemble').first().json;
const st = $('Code - Plan Photos').first().json.story || {};
const title = st.title || 'підбірка';
let text, url = c.mini_app_url;
if (A.stop === 'repeat') {
  const s = A.same || {};
const names = (s.common || []).slice(0, 4).join(', ') + ((s.common || []).length > 4 ? ' і ще ' + ((s.common || []).length - 4) : '');
  url = c.mini_app_url && s.plan_id ? c.mini_app_url + '/?startapp=post_' + s.plan_id : c.mini_app_url;
  text = s.published ? 'Таку підбірку вже публікували ' + s.date + ' («' + s.title + '»: ' + names + ') 🙌 Нову з тими самими готелями не роблю, щоб стрічка не повторювалась. Назви інші готелі — зроблю.'
    : 'Така підбірка вже чекає в апці: «' + s.title + '» на ' + s.date + ' (' + names + ') 🙌 Другу таку саму не роблю — глянь ту.';
} else {
  const miss = (A.missing || []).map(m => m.name + (m.why ? ' — ' + m.why : ''));
  text = 'Підбірку «' + title + '» поки не роблю 🙈 Перевірені фото є лише для: ' + ((A.ok_names || []).join(', ') || 'жодного пункту') + '. Бракує: ' + miss.join('; ') + '.\\n\\nНадішли свої фото цих готелів або назви інші — і попроси підбірку ще раз.';
}
return [{ json: { chat_id: c.chat_id, url, button: A.stop === 'repeat' ? '👀 Глянути підбірку' : 'Відкрити TravelLab', text, story_id: A.story_id, hold: A.stop === 'hold', supabase_url: c.supabase_url } }];`

const already = `const c = ${C};
return [{ json: { chat_id: c.chat_id, url: c.mini_app_url, button: 'Відкрити TravelLab', text: 'Ця підбірка вже в роботі або в плані 🙌 Глянь в апці.' } }];`

const buildNodes = [
  node('Execute Workflow Trigger', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, 0, { inputSource: 'passthrough' }),
  getAll('Supabase - Get Settings', 220, 'settings'),
  code('Code - Config', 440, config),
  rest('HTTP - Lock Collection', 660, 'PATCH', `={{ ${C}.supabase_url }}/rest/v1/story_queue?id=eq.{{ ${C}.story_id || '00000000-0000-0000-0000-000000000000' }}&status=eq.new&kind=eq.collection`,
    `={{ JSON.stringify({ status: 'used', choice: 'now', choice_at: $now.toISO() }) }}`, { prefer: 'return=representation', executeOnce: true }),
  ifNode('IF - Locked?', 880, '={{ $json.statusCode >= 200 && $json.statusCode < 300 && Array.isArray($json.body) && $json.body.length > 0 }}'),
  code('Code - Already', 1100, already, { y: Y }),
  tgButton('Telegram - Already', 1320, 'Code - Already', { y: Y }),
  getAll('Supabase - Get Hotels', 1100, 'hotels'),
  hashNode('HTTP - Hash Photos', 1210, { y: Y / 2 }),
  rest('HTTP - Get Media', 1320, 'GET', mediaAllUrl(`${C}.supabase_url`), null, { executeOnce: true }),
  rest('HTTP - Get Used', 1430, 'GET', usedPlansUrl(`${C}.supabase_url`), null, { executeOnce: true, y: Y / 2 }),
  code('Code - Plan Photos', 1540, planPhotos),
  ifNode('IF - Need Photos?', 1760, '={{ $json.need_any }}'),
  code('Code - Photo Jobs', 1980, jobsOut, { y: -Y }),
  node('Execute - Collection Photos', 'n8n-nodes-base.executeWorkflow', 1.2, 2200, {
    source: 'database', workflowId: { __rl: true, value: CFG.photosId, mode: 'id' }, mode: 'each', options: { waitForSubWorkflow: true },
  }, { onError: 'continueRegularOutput', y: -Y }),
  hashNode('HTTP - Hash Photos (after)', 2310, { y: -Y * 1.5 }),
  rest('HTTP - Get Media (after)', 2420, 'GET', mediaAllUrl(`${C}.supabase_url`), null, { executeOnce: true, y: -Y }),
  code('Code - Assemble', 2640, assemble),
  ifNode('IF - Build?', 2750, '={{ !$json.stop }}', { y: Y / 2 }),
  code('Code - Stop', 2860, stopMsg, { y: Y * 1.5 }),
  rest('HTTP - Story Unlock (hold)', 3080, 'PATCH', `={{ ${C}.supabase_url }}/rest/v1/story_queue?id=eq.{{ $json.hold && $json.story_id ? $json.story_id : '00000000-0000-0000-0000-000000000000' }}&status=eq.used`,
    `={{ JSON.stringify({ status: 'new', choice: null, choice_at: null }) }}`, { executeOnce: true, y: Y * 1.5 }),
  tgButton('Telegram - Stop Reply', 3300, 'Code - Stop', { y: Y * 1.5 }),
  rest('HTTP - Insert Plan', 2860, 'POST', `={{ ${C}.supabase_url }}/rest/v1/content_plan`, "={{ JSON.stringify($json.plan_row) }}", { prefer: 'return=representation', executeOnce: true }),
  ifNode('IF - Plan Created?', 3080, '={{ $json.statusCode >= 200 && $json.statusCode < 300 && Array.isArray($json.body) && $json.body.length > 0 }}'),
  getAll('Supabase - Get Rules', 3300, 'ira_rules', 'status=eq.active'),
  code('Code - Gen Input', 3520, genInput),
  node('Execute - Post Generator', 'n8n-nodes-base.executeWorkflow', 1.2, 3740, {
    source: 'database', workflowId: { __rl: true, value: CFG.generatorId, mode: 'id' }, mode: 'once', options: { waitForSubWorkflow: true },
  }, { onError: 'continueRegularOutput' }),
  code('Code - Gen Parse', 3960, genParse),
  ifNode('IF - Generated?', 4180, '={{ $json._ok }}'),
  rest('HTTP - Add Version', 4400, 'POST', `={{ ${C}.supabase_url }}/rest/v1/rpc/tl_add_version`, "={{ JSON.stringify($json.rpc) }}", { prefer: 'return=representation', executeOnce: true }),
  code('Code - Result', 4620, result),
  ifNode('IF - Done?', 4840, '={{ $json.ok }}'),
  tgButton('Telegram - Done', 5060, 'Code - Result', { y: -Y / 2 }),
  rest('HTTP - Plan Revert', 5060, 'PATCH', `={{ ${C}.supabase_url }}/rest/v1/content_plan?id=eq.{{ $json.plan_id || '00000000-0000-0000-0000-000000000000' }}&review_status=eq.generating`,
    `={{ JSON.stringify({ review_status: 'skipped', review_note: 'Підбірка: пост не згенерувався', updated_at: $now.toISO() }) }}`, { executeOnce: true, y: Y }),
  rest('HTTP - Story Unlock', 5280, 'PATCH', `={{ ${C}.supabase_url }}/rest/v1/story_queue?id=eq.{{ $('Code - Result').first().json.story_id || '00000000-0000-0000-0000-000000000000' }}&status=eq.used`,
    `={{ JSON.stringify({ status: 'new', choice: null, choice_at: null }) }}`, { executeOnce: true, y: Y }),
  tgText('Telegram - Fail Admin', 5500, "={{ $('Code - Result').first().json.admin_chat_id }}", "={{ $('Code - Result').first().json.admin_text }}", { y: Y }),
  tgButton('Telegram - Fail Reply', 5720, 'Code - Result', { y: Y }),
  ...(isTest ? [rest('HTTP - Test Cleanup', 5280, 'PATCH', `={{ ${C}.supabase_url }}/rest/v1/content_plan?id=eq.{{ $('Code - Result').first().json.url.split('post_')[1] || '00000000-0000-0000-0000-000000000000' }}`,
    `={{ JSON.stringify({ review_status: 'skipped', review_note: 'ТЕСТ сет K — тестова підбірка', updated_at: $now.toISO() }) }}`, { executeOnce: true, y: -Y / 2 })] : []),
]
const buildConn = {
  'Execute Workflow Trigger': to('Supabase - Get Settings'),
  'Supabase - Get Settings': to('Code - Config'),
  'Code - Config': to('HTTP - Lock Collection'),
  'HTTP - Lock Collection': to('IF - Locked?'),
  'IF - Locked?': branches('Supabase - Get Hotels', 'Code - Already'),
  'Code - Already': to('Telegram - Already'),
  'Supabase - Get Hotels': to('HTTP - Hash Photos'),
  'HTTP - Hash Photos': to('HTTP - Get Media'),
  'HTTP - Get Media': to('HTTP - Get Used'),
  'HTTP - Get Used': to('Code - Plan Photos'),
  'Code - Plan Photos': to('IF - Need Photos?'),
  'IF - Need Photos?': branches('Code - Photo Jobs', 'Code - Assemble'),
  'Code - Photo Jobs': to('Execute - Collection Photos'),
  'Execute - Collection Photos': to('HTTP - Hash Photos (after)'),
  'HTTP - Hash Photos (after)': to('HTTP - Get Media (after)'),
  'HTTP - Get Media (after)': to('Code - Assemble'),
  'Code - Assemble': to('IF - Build?'),
  'IF - Build?': branches('HTTP - Insert Plan', 'Code - Stop'),
  'Code - Stop': to('HTTP - Story Unlock (hold)'),
  'HTTP - Story Unlock (hold)': to('Telegram - Stop Reply'),
  'HTTP - Insert Plan': to('IF - Plan Created?'),
  'IF - Plan Created?': branches('Supabase - Get Rules', 'Code - Result'),
  'Supabase - Get Rules': to('Code - Gen Input'),
  'Code - Gen Input': to('Execute - Post Generator'),
  'Execute - Post Generator': to('Code - Gen Parse'),
  'Code - Gen Parse': to('IF - Generated?'),
  'IF - Generated?': branches('HTTP - Add Version', 'Code - Result'),
  'HTTP - Add Version': to('Code - Result'),
  'Code - Result': to('IF - Done?'),
  'IF - Done?': branches('Telegram - Done', 'HTTP - Plan Revert'),
  ...(isTest ? { 'Telegram - Done': to('HTTP - Test Cleanup') } : {}),
  'HTTP - Plan Revert': to('HTTP - Story Unlock'),
  'HTTP - Story Unlock': to('Telegram - Fail Admin'),
  'Telegram - Fail Admin': to('Telegram - Fail Reply'),
}

// T2: нічний тест без повідомлень (T2_SILENT=1 node … test-update): Telegram-вузли тестової копії вимкнені
if (isTest && process.env.T2_SILENT) for (const n of [...photosNodes, ...buildNodes]) if (n.type === 'n8n-nodes-base.telegram') n.disabled = true
const settings = { executionOrder: 'v1' }
const pre = isTest ? '[TEST] ' : ''
const photosWf = { name: pre + '[TravelLab] Collection Photos (sub) · агент фото для підбірки', nodes: photosNodes, connections: photosConn, settings }
const buildWf = { name: pre + '[TravelLab] Collection Build (sub) · пост-підбірка', nodes: buildNodes, connections: buildConn, settings }

if (!isTest) {
  writeFileSync(join(here, 'collection_photos.json'), JSON.stringify(photosWf, null, 2))
  writeFileSync(join(here, 'collection_build.json'), JSON.stringify(buildWf, null, 2))
}
if (mode === 'dump') { console.log('dumped', photosNodes.length, '+', buildNodes.length, 'nodes'); process.exit(0) }

const mcp = JSON.parse(readFileSync(join(here, '..', '..', '..', '.mcp.json'), 'utf8'))
const env = (mcp.mcpServers || mcp)['n8n-mcp'].env
const base = env.N8N_API_URL.replace(/\/$/, '')
const api = base.endsWith('/api/v1') ? base : base + '/api/v1'
const headers = { 'X-N8N-API-KEY': env.N8N_API_KEY, 'Content-Type': 'application/json' }
const send = async (id, wf) => {
  const r = await fetch(id ? `${api}/workflows/${id}` : `${api}/workflows`, { method: id ? 'PUT' : 'POST', headers, body: JSON.stringify(wf) })
  const t = await r.text()
  let j = null
  try { j = JSON.parse(t) } catch {}
  console.log(r.status, j ? `${j.id} ${j.name}` : t.slice(0, 500))
  return j
}
if (mode === 'create' || mode === 'test-create') {
  // спершу агент фото — його id потрібен у Build
  const p = await send(null, photosWf)
  CFG.photosId = p.id
  const n = buildNodes.find((x) => x.name === 'Execute - Collection Photos')
  n.parameters.workflowId.value = p.id
  await send(null, buildWf)
} else if (mode === 'update' || mode === 'test-update') {
  if (!process.argv[3]) throw new Error('update <buildId> [photosId]  (прод: aQ7nPpjkyw7VJep9 iQJL9LRtJl7G8Xmw; тест: G1If4sPjJ6LQVMGX 0UV2H7DGlTq4CL0u)')
  await send(CFG.photosId, photosWf)
  await send(process.argv[3], buildWf)
}
