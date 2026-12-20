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

const here = dirname(fileURLToPath(import.meta.url))
const mode = process.argv[2] || 'dump'
const isTest = mode.startsWith('test-')
const CFG = {
  supabase: { id: 'oj5JHcgmtpi0FPHx', name: 'Travel Lab Test' },
  telegram: { id: process.env.TL_TG_CRED_ID || 'n0IdHhMlzZgnnc7K', name: 'TravelLab Ira Bot' },
  openai: { id: 'W0SZsbrcQTP4Dcjx', name: 'n8n_easypanel_p2p_mira' },
  // Pixabay (Query Auth: key=<ключ>, ID QaOnWSBTAHKV8egE) — заводить Влад; без нього напрямки беруть лише фото Іри з бази
  pixabay: { id: process.env.TL_PIXABAY_CRED_ID || 'QaOnWSBTAHKV8egE', name: 'Pixabay API' },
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

// ═══════════════════════ 2) Collection Photos (sub) ═══════════════════════
const URLJS = `// без глобального URL (пісочниця n8n): хост і абсолютна адреса регулярками
const host = (u) => ((String(u || '').match(/^https?:\\/\\/([^/?#]+)/i) || [])[1] || '').replace(/^www\\./i, '').toLowerCase();
const absUrl = (u, base) => {
  u = String(u || '').trim();
  if (/^https?:\\/\\//i.test(u)) return u;
  if (u.startsWith('//')) return 'https:' + u;
  const m = String(base || '').match(/^(https?:\\/\\/[^/?#]+)([^?#]*)/i);
  if (!m) return null;
  if (u.startsWith('/')) return m[1] + u;
  return m[1] + m[2].replace(/[^/]*$/, '') + u;
};`
// Вхід: { key, name, country, place, need, supabase_url, exclude: [source_url…] }
const P_JOB = "$('Execute Workflow Trigger').first().json"

const pJob = `// Один пункт підбірки → що шукаємо
const j = ${P_JOB};
const need = Math.max(0, Math.min(5, Number(j.need) || 0));
const place = !!j.place;
const pixabay = ${CFG.pixabay ? 'true' : 'false'};
return [{ json: { ...j, need, place, go: need > 0 } }];`

const pSitePrompt = `={{ JSON.stringify({
  model: 'gpt-4.1-mini',
  tools: [{ type: 'web_search_preview' }],
  input: ($json.place
    ? 'Знайди ОФІЦІЙНИЙ сайт для «' + $json.name + '»' + ($json.country ? ' (' + $json.country + ')' : '') + ': якщо це приватний острів чи курорт — сайт самого курорту / його оператора, інакше — офіційна туристична рада країни чи регіону (на кшталт visitmaldives.com). НЕ Booking/TripAdvisor/Expedia/агрегатори/Instagram/Pinterest/Wikipedia. '
    : 'Знайди ОФІЦІЙНИЙ сайт готелю «' + $json.name + '»' + ($json.country ? ' (' + $json.country + ')' : '') + ' — сайт самого готелю або його бренду, НЕ Booking/TripAdvisor/Expedia/агрегатори/Instagram/Pinterest. ') +
    'Поверни СТРОГО JSON без тексту навколо: {"site": "https://… головна офіційного сайту або null", "pages": ["до 3 URL сторінок цього ж сайту з фото: gallery / photos / rooms / villas / dining / spa"]}. Якщо офіційного сайту не знайшов — {"site": null, "pages": []}.'
}) }}`

const pSitePages = `// Відповідь пошуку → сторінки офіційного сайту (той самий домен), до 3 + головна
const r = $input.first().json;
let txt = '';
try { for (const o of (r.body && r.body.output) || []) for (const c of o.content || []) if (c.type === 'output_text') txt += c.text; } catch (e) {}
let p = {};
try { const m = txt.match(/\\{[\\s\\S]*\\}/); p = m ? JSON.parse(m[0]) : {}; } catch (e) { p = {}; }
const BAD = /booking\\.|tripadvisor|expedia|agoda|hotels\\.com|instagram|facebook|pinterest|kayak|trivago|google\\./i;
${URLJS}
const site = typeof p.site === 'string' && /^https?:\\/\\//.test(p.site) && !BAD.test(p.site) ? p.site : null;
const root = site ? host(site).split('.').slice(-2).join('.') : '';
const pages = [...new Set([...(Array.isArray(p.pages) ? p.pages : []), site].filter(u => typeof u === 'string' && /^https?:\\/\\//.test(u) && !BAD.test(u) && root && host(u).endsWith(root)))].slice(0, 4);
const job = ${P_JOB};
if (!pages.length) return [{ json: { skip: true, site: null, note: 'офіційний сайт не знайдено', search_status: r.statusCode } }];
return pages.map(u => ({ json: { url: u, site } }));`

const pExtract = `// HTML сторінок → кандидати-фото (великі jpg/webp з того самого сайту); логотипи, іконки, svg, мініатюри — геть
${URLJS}
const pages = $('Code - Site Pages').all().map(i => i.json);
const res = $input.all().map(i => i.json);
const job = ${P_JOB};
const seen = new Set((job.exclude || []).map(u => String(u).split('?')[0]));
const out = [];
const BAD = /logo|icon|favicon|sprite|avatar|badge|award|tripadvisor|map|plan|placeholder|blank|pixel|\\.svg|\\.gif|-150x|-300x|thumb|_xs|_sm\\b/i;
const add = (u, base, page) => {
  if (!u) return;
  u = String(u).trim().replace(/&amp;/g, '&');
  if (u.startsWith('data:')) return;
  u = absUrl(u, base); if (!u) return;
  if (!/^https?:/.test(u) || BAD.test(u) || !/\\.(jpe?g|webp|png)(\\?|$)|\\/image|format=(jpe?g|webp)|imgix|cloudinary|ctfassets/i.test(u)) return;
  const key = u.split('?')[0];
  if (seen.has(key) || seen.has(u)) return;
  seen.add(key);
  out.push({ url: u, source_url: page, origin: 'hotel_site', credit: null });
};
res.forEach((r, i) => {
  const page = (pages[i] || {}).url;
  if (!page) return;
  const html = typeof r.body === 'string' ? r.body : typeof r.data === 'string' ? r.data : '';
  if (!html) return;
  for (const m of html.matchAll(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*content=["']([^"']+)["']/gi)) add(m[1], page, page);
  for (const m of html.matchAll(/(?:srcset|data-srcset)=["']([^"']+)["']/gi)) {
    const best = m[1].split(',').map(s => s.trim().split(/\\s+/)).map(([u, w]) => ({ u, w: parseInt(w) || 0 })).sort((a, b) => b.w - a.w)[0];
    if (best && (best.w === 0 || best.w >= 900)) add(best.u, page, page);
  }
  for (const m of html.matchAll(/<img[^>]+(?:data-src|data-lazy-src|src)=["']([^"']+)["']/gi)) add(m[1], page, page);
  for (const m of html.matchAll(/background-image:\\s*url\\(['"]?([^'")]+)['"]?\\)/gi)) add(m[1], page, page);
  // галереї, що вантажить JS: будь-які абсолютні адреси jpg/webp у тексті сторінки (у т.ч. екрановані в JSON https:\\/\\/)
  for (const m of html.matchAll(/https?:(?:\\\\?\\/){2}[^"'\\s()<>]+?\\.(?:jpe?g|webp)(?:\\?[^"'\\s()<>]*)?/gi)) add(m[0].replace(/\\\\\\//g, '/'), page, page);
});
const cands = out.slice(0, 14);
if (!cands.length) return [{ json: { skip: true, note: 'на сторінках сайту не знайшов великих фото' } }];
return cands.map(c => ({ json: c }));`

const pPixabayUrl = `={{ 'https://pixabay.com/api/?image_type=photo&orientation=vertical&min_width=800&safesearch=true&per_page=40&q=' + encodeURIComponent($json.q) }}`

const pPlaceEnPrompt = `={{ JSON.stringify({
  model: 'gpt-4.1-mini',
  input: 'Pixabay не розуміє українську. Дай англійську назву цього місця для пошуку стокових travel-фото — ЛИШЕ назва (1–3 слова, напр. «Mauritius», «Sri Lanka», «Zanzibar»), без слів beach/nature/travel: «' + $json.name + '»' + ($json.country && $json.country !== $json.name ? ' (' + $json.country + ')' : '') + '. Поверни СТРОГО JSON: {"q": "english query"}'
}) }}`

const pPlaceQuery = `// Англійський запит для Pixabay (модель не відповіла → назва + країна як є)
const job = ${P_JOB};
const r = $input.first().json;
let txt = '';
try { for (const o of (r.body && r.body.output) || []) for (const c of o.content || []) if (c.type === 'output_text') txt += c.text; } catch (e) {}
let q = '';
try { const m = txt.match(/\\{[\\s\\S]*\\}/); q = String((m ? JSON.parse(m[0]) : {}).q || '').trim(); } catch (e) { q = ''; }
if (!q) q = String(job.name || '') + (job.country && job.country !== job.name ? ' ' + job.country : '') + ' travel';
return [{ json: { ...job, q } }];`

const pPixabayCands = `// Pixabay → кандидати (largeImageURL), автор у credit
const r = $input.first().json;
const job = ${P_JOB};
const seen = new Set(job.exclude || []);
const photos = (r.body && Array.isArray(r.body.hits) ? r.body.hits : []).filter(p => p && p.largeImageURL && !seen.has(p.pageURL));
if (!photos.length) return [{ json: { skip: true, note: 'Pixabay нічого не дав (' + (r.statusCode || '?') + ')' } }];
return photos.slice(0, 16).map(p => ({ json: { url: p.largeImageURL, source_url: p.pageURL, origin: 'pixabay', credit: p.user ? 'Фото: ' + p.user + ' / Pixabay' : 'Pixabay' } }));`

// Кандидати качаємо самі: бачимо тип і розмір, а OpenAI отримує лише ті URL, що реально віддають картинку
const pValid = `// Скачані кандидати → лише справжні фото 60 КБ … 12 МБ
const c = $('IF - Candidates?').all().map(i => i.json);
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
if (!out.length) return [{ json: { skip: true, note: 'жоден кандидат не віддав фото' } }];
return out.slice(0, 16);`

const pVisionBody = `={{ JSON.stringify((() => {
  const job = ${P_JOB};
  const c = $input.all().map(i => i.json);
  const what = job.place ? 'напрямок / місце «' + job.name + '»' : 'готель «' + job.name + '»';
  const content = [{ type: 'input_text', text: 'Це кандидати у фото для Instagram-підбірки luxury travel-агенції, пункт — ' + what + (job.country ? ' (' + job.country + ')' : '') + '. ' +
    'Обери до ' + job.need + ' НАЙКРАЩИХ і РІЗНИХ кадрів (номер/вілла, басейн чи пляж, вид, ресторан чи деталь інтерʼєру). НЕ бери: логотипи, текст чи банери, карти, плани, колажі, кадри з людьми на передньому плані (персонал, гості, обличчя — краще кадр без людей), розмиті, дублікати, кадри явно не з цього місця. ' +
    'Нумерація фото з 0 у порядку надсилання. Поверни СТРОГО JSON: {"pick": [{"i": 0, "scene": "room|pool|beach|view|dining|spa|exterior|detail|nature"}]}. Якщо жодне не підходить — {"pick": []}.' }];
  c.forEach(x => content.push({ type: 'input_image', image_url: x.url, detail: 'low' }));
  return { model: 'gpt-4.1-mini', input: [{ role: 'user', content }] };
})()) }}`

const pPick = `// Вибір моделі → до need фото з бінарником; модель не відповіла → перші need за порядком (сторінка/Pixabay уже відсортовані)
const job = ${P_JOB};
const v = $input.first().json;
const cands = $('Code - Valid Photos').all();
let txt = '';
try { for (const o of (v.body && v.body.output) || []) for (const c of o.content || []) if (c.type === 'output_text') txt += c.text; } catch (e) {}
let pick = null;
try { const m = txt.match(/\\{[\\s\\S]*\\}/); pick = m ? JSON.parse(m[0]).pick : null; } catch (e) { pick = null; }
let chosen = Array.isArray(pick) ? pick.filter(p => p && Number.isInteger(p.i) && cands[p.i]).slice(0, job.need) : null;
const vision = !!chosen;
if (!chosen) chosen = cands.slice(0, job.need).map((_, i) => ({ i, scene: null }));
const h = (s) => { let x = 2166136261; for (const ch of String(s)) { x ^= ch.codePointAt(0); x = Math.imul(x, 16777619) >>> 0; } return x.toString(16).padStart(8, '0'); };
const slug = String(job.name || 'item').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
if (!chosen.length) return [{ json: { skip: true, note: 'модель не обрала жодного фото', vision } }];
return chosen.map(p => {
  const c = cands[p.i];
  const ext = /webp/i.test(c.json.mime) ? 'webp' : /png/i.test(c.json.mime) ? 'png' : 'jpg';
  const id = h(c.json.url) + h(job.name);
  return { json: { ...c.json, scene: p.scene, vision, media_id: 'FND-' + id.slice(0, 12), path: 'found/' + slug + '/' + id.slice(0, 12) + '.' + ext }, binary: c.binary };
});`

const pRows = `// Завантажені файли → рядки media (FND-…, hotel_id NULL, destination = назва пункту)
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
  rows.push({ media_id: x.media_id, hotel_id: null, type: 'photo', source: 'hotel_presskit', quality: 'agent_found', storage_path: x.path, synced_at: now,
    destination: String(job.name).slice(0, 120), usage_count: 0, tags: x.scene ? [x.scene] : [],
    description: ((x.origin === 'pixabay' ? (x.credit || 'Pixabay') : 'Сайт готелю ' + host(x.source_url)) + ' · знайдено агентом для підбірки · ' + (x.origin === 'pixabay' ? x.source_url || x.url : x.url)).slice(0, 400) });
});
return [{ json: { rows, failed: items.length - rows.length } }];`

const pOut = `// Підсумок агента для Collection Build
const job = ${P_JOB};
let added = [];
try { const r = $('HTTP - Insert Media').first().json; if (r.statusCode >= 200 && r.statusCode < 300 && Array.isArray(r.body)) added = r.body.map(x => x.media_id); } catch (e) {}
let note = '';
for (const n of ['Code - Job', 'Code - Site Pages', 'Code - Site Cands', 'Code - Pixabay Cands', 'Code - Place Query', 'Code - Valid Photos', 'Code - Pick Photos']) {
  try { const j = $(n).first().json; if (j && j.skip) { note = j.note || ''; break; } } catch (e) {}
}
return [{ json: { key: job.key, name: job.name, need: job.need, added, note: added.length ? '' : (note || 'нічого не знайшов') } }];`

const photosNodes = [
  node('Execute Workflow Trigger', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, 0, { inputSource: 'passthrough' }),
  code('Code - Job', 220, pJob),
  ifNode('IF - Go?', 440, '={{ $json.go }}'),
  ifNode('IF - Place?', 660, '={{ $json.place }}'),
  // готель: офіційний сайт → сторінки → картинки
  openai('OpenAI - Find Site', 880, pSitePrompt, { executeOnce: true, y: Y }),
  code('Code - Site Pages', 1100, pSitePages, { y: Y }),
  ifNode('IF - Pages?', 1320, '={{ !$json.skip }}', { y: Y }),
  node('HTTP - Fetch Page', 'n8n-nodes-base.httpRequest', 4.2, 1540, {
    method: 'GET', url: '={{ $json.url }}', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'User-Agent', value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36' }, { name: 'Accept', value: 'text/html' }] },
    options: { timeout: 20000, redirect: { redirect: { maxRedirects: 5 } }, response: { response: { fullResponse: true, neverError: true, responseFormat: 'text' } } },
  }, { onError: 'continueRegularOutput', y: Y }),
  code('Code - Site Cands', 1760, pExtract, { executeOnce: false, y: Y }),
  // напрямок: Pixabay
  ...(CFG.pixabay ? [openai('OpenAI - Place EN', 770, pPlaceEnPrompt, { executeOnce: true, y: -Y }), code('Code - Place Query', 825, pPlaceQuery, { y: -Y }), node('HTTP - Pixabay Search', 'n8n-nodes-base.httpRequest', 4.2, 880, {
    method: 'GET', url: pPixabayUrl, authentication: 'genericCredentialType', genericAuthType: 'httpQueryAuth',
    options: { timeout: 20000, response: { response: { fullResponse: true, neverError: true } } },
  }, { credentials: { httpQueryAuth: CFG.pixabay }, onError: 'continueRegularOutput', executeOnce: true, y: -Y }),
  code('Code - Pixabay Cands', 1100, pPixabayCands, { y: -Y })] : []),
  // спільне: скачати → перевірити → vision → Storage → media
  ifNode('IF - Candidates?', 1980, '={{ !$json.skip }}'),
  node('HTTP - Download', 'n8n-nodes-base.httpRequest', 4.2, 2200, {
    method: 'GET', url: '={{ $json.url }}', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'User-Agent', value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36' }] },
    options: { timeout: 30000, response: { response: { responseFormat: 'file', outputPropertyName: 'data' } } },
  }, { onError: 'continueRegularOutput' }),
  code('Code - Valid Photos', 2420, pValid, { executeOnce: false }),
  ifNode('IF - Valid?', 2640, '={{ !$json.skip }}'),
  openai('OpenAI - Pick Photos', 2860, pVisionBody, { executeOnce: true }),
  code('Code - Pick Photos', 3080, pPick),
  ifNode('IF - Picked?', 3300, '={{ !$json.skip }}'),
  node('HTTP - Upload', 'n8n-nodes-base.httpRequest', 4.2, 3520, {
    method: 'POST', url: `={{ ${P_JOB}.supabase_url }}/storage/v1/object/post-media/{{ $json.path }}`,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
    sendHeaders: true, headerParameters: { parameters: [{ name: 'x-upsert', value: 'true' }, { name: 'Content-Type', value: '={{ $json.mime }}' }] },
    sendBody: true, contentType: 'binaryData', inputDataFieldName: 'data',
    options: { timeout: 60000, response: { response: { fullResponse: true, neverError: true } } },
  }, { credentials: sb, onError: 'continueRegularOutput' }),
  code('Code - Media Rows', 3740, pRows, { executeOnce: false }),
  rest('HTTP - Insert Media', 3960, 'POST', `={{ ${P_JOB}.supabase_url }}/rest/v1/media?on_conflict=media_id`,
    '={{ JSON.stringify($json.rows) }}', { prefer: 'resolution=merge-duplicates,return=representation', executeOnce: true }),
  code('Code - Photos Out', 4180, pOut, { y: Y / 2 }),
]
const photosConn = {
  'Execute Workflow Trigger': to('Code - Job'),
  'Code - Job': to('IF - Go?'),
  'IF - Go?': branches('IF - Place?', 'Code - Photos Out'),
  // напрямок без ключа Pixabay — офіційний сайт курорту / острова / туристичної ради (план 08.12: джерело №2–3)
  'IF - Place?': branches(CFG.pixabay ? 'OpenAI - Place EN' : 'OpenAI - Find Site', 'OpenAI - Find Site'),
  ...(CFG.pixabay ? { 'OpenAI - Place EN': to('Code - Place Query'), 'Code - Place Query': to('HTTP - Pixabay Search'), 'HTTP - Pixabay Search': to('Code - Pixabay Cands'), 'Code - Pixabay Cands': to('IF - Candidates?') } : {}),
  'OpenAI - Find Site': to('Code - Site Pages'),
  'Code - Site Pages': to('IF - Pages?'),
  'IF - Pages?': branches('HTTP - Fetch Page', 'Code - Photos Out'),
  'HTTP - Fetch Page': to('Code - Site Cands'),
  'Code - Site Cands': to('IF - Candidates?'),
  'IF - Candidates?': branches('HTTP - Download', 'Code - Photos Out'),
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
const POOL_JS = `// Фото пункту по порядку пріоритету: свої Іри (hotel_id) → знайдені/острівні з цією назвою (destination) →
// для напрямку ще й фото Іри з готелів цієї країни (по черзі з різних готелів — щоб сітка не була з одного готелю)
const norm = (s) => String(s || '').toLowerCase().replace(/[’ʼ']/g, '').replace(/\\s+/g, ' ').trim();
const PLACE = [['мальдів', 'maldives'], ['сейшел', 'seychelles'], ['маврик', 'mauritius'], ['занзібар', 'tanzania'], ['zanzibar', 'tanzania'], ['танзан', 'tanzania'],
  ['шрі-ланк', 'sri lanka'], ['шрі ланк', 'sri lanka'], ['шри-ланк', 'sri lanka'], ['греці', 'greece'], ['корфу', 'greece'], ['пелопоннес', 'greece'], ['бора-бора', 'french polynesia'],
  ['полінез', 'french polynesia'], ['сардин', 'italy'], ['італі', 'italy'], ['оае', 'uae'], ['дубай', 'uae'], ['таїланд', 'thailand'], ['балі', 'indonesia'], ['кені', 'kenya'], ['марокко', 'morocco']];
const countryOf = (name) => { const n = norm(name); const hit = PLACE.find(([k]) => n.includes(k)); return hit ? hit[1] : n; };
const poolFor = (it, media, hotels) => {
  const own = it.hotel_id ? media.filter(m => m.hotel_id === it.hotel_id).sort((a, b) => (a.usage_count || 0) - (b.usage_count || 0)) : [];
  const keys = [norm(it.name), norm(it.said)].filter(Boolean);
  const byName = media.filter(m => !m.hotel_id && m.destination && keys.some(k => norm(m.destination) === k || (it.place && norm(m.destination).includes(k))));
  let country = [];
  if (it.place) {
    const c = countryOf(it.name || it.said);
    const hs = Object.values(hotels).filter(h => h && norm(h.country) === c && h.status !== 'Inactive').map(h => h.hotel_id);
    const by = hs.map(id => media.filter(m => m.hotel_id === id).sort((a, b) => (a.usage_count || 0) - (b.usage_count || 0)));
    for (let k = 0; by.some(l => l[k]); k++) for (const l of by) if (l[k]) country.push(l[k]);
  }
  const seen = new Set(), out = [];
  for (const m of [...own, ...byName, ...country]) if (!seen.has(m.media_id)) { seen.add(m.media_id); out.push(m); }
  return out;
};`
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

const planPhotos = `// Пункти підбірки → скільки фото вже є (свої Іри + знайдені агентом раніше) → кому шукати
${POOL_JS}
const c = ${C};
const st = $('HTTP - Lock Collection').first().json.body[0];
const col = st.collection || {};
const hotels = Object.fromEntries($('Supabase - Get Hotels').all().map(i => i.json).filter(h => h && h.hotel_id).map(h => [h.hotel_id, h]));
const mb = ($('HTTP - Get Media').first().json || {}).body;
if (!Array.isArray(mb)) throw new Error('media: ' + JSON.stringify(mb).slice(0, 200));
const media = mb.filter(m => m && m.storage_path);
const items = (Array.isArray(col.items) ? col.items : []).slice(0, 9).map((x, i) => {
  const h = x.hotel_id ? hotels[x.hotel_id] || null : null;
  const name = h ? h.name : String(x.name || '').trim();
  return { key: 'i' + i, name, said: x.name, hotel_id: h ? h.hotel_id : null, place: !!x.place, country: h ? h.country : null, words: x.words || null };
});
const pool = (it) => poolFor(it, media, hotels);
const jobs = items.map((it, i) => {
  const have = pool(it).length;
  const want = i === 0 ? 5 : 4; // перший пункт дає ще й обкладинку
  return { key: it.key, name: it.name, country: it.country, place: it.place, need: Math.max(0, want - have), have, supabase_url: c.supabase_url,
    exclude: media.filter(m => m.destination && norm(m.destination) === norm(it.name)).map(m => (String(m.description || '').match(/https?:\\/\\/\\S+$/) || [''])[0]).filter(Boolean) };
}).filter(j => j.need > 0);
return [{ json: { items, jobs, need_any: jobs.length > 0, theme: col.theme || st.title || null, ask: st.ask || null, story: st } }];`

const jobsOut = `return $('Code - Plan Photos').first().json.jobs.map(j => ({ json: j }));`

const assemble = `// Фото по пунктах → обкладинка + сітки, слот у плані, вхід генератора
${POOL_JS}
const c = ${C};
const P = $('Code - Plan Photos').first().json;
let media = [];
let after = null;
try { after = $('HTTP - Get Media (after)').first().json; } catch (e) { after = null; }
media = ((after && after.statusCode === 200 && Array.isArray(after.body) ? after : $('HTTP - Get Media').first().json).body || []).filter(m => m && m.storage_path);
const hotels = Object.fromEntries($('Supabase - Get Hotels').all().map(i => i.json).filter(h => h && h.hotel_id).map(h => [h.hotel_id, h]));
let report = [];
try { report = $('Execute - Collection Photos').all().map(i => i.json); } catch (e) { report = []; }
const used = new Set();
// різні сцени: спершу свої фото Іри, потім знайдені; за першим тегом не повторюємось, поки є вибір
const choose = (it, n) => {
  const all = poolFor(it, media, hotels).filter(m => !used.has(m.media_id));
  const out = [], scenes = new Set();
  // готель: різні сцени за першим тегом; напрямок: порядок poolFor (різні готелі по черзі)
  if (!it.place) for (const m of all) { const sc = (m.tags || [])[0] || m.media_id; if (out.length < n && !scenes.has(sc)) { out.push(m); scenes.add(sc); } }
  for (const m of all) if (out.length < n && !out.includes(m)) out.push(m);
  out.forEach(m => used.add(m.media_id));
  return out;
};
const items = P.items;
const coverPick = items.length ? choose(items[0], 1)[0] || null : null;
const slides = items.map(it => ({ name: it.name, place: it.place, hotel_id: it.hotel_id, media_ids: choose(it, 4).map(m => m.media_id) }));
if (!coverPick && slides[0] && slides[0].media_ids[0]) { /* обкладинка = перше фото першого пункту */ }
const coverId = coverPick ? coverPick.media_id : (slides[0] && slides[0].media_ids[0]) || null;
// тема на обкладинці: без числа на початку («три флагманські…» / «топ-5…») — велика цифра вже скаже скільки
const theme = String(P.theme || 'Підбірка').replace(/^\\s*(топ[- ]?)?(\\d+|два|дві|три|чотири|пʼять|п'ять|шість|сім|вісім|девʼять|дев'ять)\\s+/i, '').trim();
const found = media.filter(m => m.quality === 'agent_found' && slides.some(s => s.media_ids.includes(m.media_id)));
const foundNames = [...new Set(slides.filter(s => s.media_ids.some(id => found.some(f => f.media_id === id))).map(s => s.name))];
const thin = slides.filter(s => s.media_ids.length < 4).map(s => s.name + ' (' + s.media_ids.length + ')');
const nodata = items.filter(it => !it.words && !(it.hotel_id && hotels[it.hotel_id] && hotels[it.hotel_id].key_detail)).map(it => it.name);
const collection = { v: 1, cover: { media_id: coverId, num: slides.length, title: theme, sub: null }, slides: slides.map(s => ({ name: s.name, place: s.place, media_ids: s.media_ids })) };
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
  found_names: foundNames, thin, nodata, photo_report: report, slides_count: slides.length + 1 } }];`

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
if (A.found_names.length) notes.push('Частину фото знайшов агент на офіційних сайтах (' + A.found_names.join(', ') + ') — глянь, чи пасують');
if (A.thin.length) notes.push('Мало фото (у дужках скільки є): ' + A.thin.join(', ') + ' — можна додати свої через «Фото острова» / «Фото готелю»');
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
const title = A.theme || st.title || 'підбірка';
const url = planId && c.mini_app_url ? c.mini_app_url + '/?startapp=post_' + planId : c.mini_app_url;
let notes = [];
try { notes = $('Code - Gen Parse').first().json.notes || []; } catch (e) {}
if (ok) return [{ json: { ok: true, chat_id: c.chat_id, url, button: '👀 Глянути підбірку',
  text: 'Готово ✨ Підбірка «' + title + '» — ' + (A.slides_count || '') + ' слайдів для Instagram ' + (A.when_text || '') + '.' + (notes.length ? '\\n\\n' + notes.map(n => '• ' + n).join('\\n') : '') + '\\n\\nГлянь і затверди в апці.' } }];
return [{ json: { ok: false, plan_id: planId, story_id: st.id || c.story_id, supabase_url: c.supabase_url, admin_chat_id: c.admin_chat_id,
  admin_text: '⚠️ Підбірка «' + title + '» не вийшла: ' + note + (planId ? '\\nслот ' + planId : ''),
  chat_id: c.chat_id, url: c.mini_app_url, button: 'Відкрити TravelLab',
  text: 'Не вийшло зробити підбірку «' + title + '» 🙈 Вона збережена — Влад подивиться.' } }];`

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
  rest('HTTP - Get Media', 1320, 'GET', `={{ ${C}.supabase_url }}/rest/v1/media?select=media_id,hotel_id,destination,source,quality,storage_path,tags,usage_count,description&storage_path=not.is.null&or=(type.is.null,type.eq.photo)&limit=5000`,
    null, { executeOnce: true }),
  code('Code - Plan Photos', 1540, planPhotos),
  ifNode('IF - Need Photos?', 1760, '={{ $json.need_any }}'),
  code('Code - Photo Jobs', 1980, jobsOut, { y: -Y }),
  node('Execute - Collection Photos', 'n8n-nodes-base.executeWorkflow', 1.2, 2200, {
    source: 'database', workflowId: { __rl: true, value: CFG.photosId, mode: 'id' }, mode: 'each', options: { waitForSubWorkflow: true },
  }, { onError: 'continueRegularOutput', y: -Y }),
  rest('HTTP - Get Media (after)', 2420, 'GET', `={{ ${C}.supabase_url }}/rest/v1/media?select=media_id,hotel_id,destination,source,quality,storage_path,tags,usage_count,description&storage_path=not.is.null&or=(type.is.null,type.eq.photo)&limit=5000`,
    null, { executeOnce: true, y: -Y }),
  code('Code - Assemble', 2640, assemble),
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
  'Supabase - Get Hotels': to('HTTP - Get Media'),
  'HTTP - Get Media': to('Code - Plan Photos'),
  'Code - Plan Photos': to('IF - Need Photos?'),
  'IF - Need Photos?': branches('Code - Photo Jobs', 'Code - Assemble'),
  'Code - Photo Jobs': to('Execute - Collection Photos'),
  'Execute - Collection Photos': to('HTTP - Get Media (after)'),
  'HTTP - Get Media (after)': to('Code - Assemble'),
  'Code - Assemble': to('HTTP - Insert Plan'),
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
