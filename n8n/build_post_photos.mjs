// node n8n/build_post_photos.mjs [dump | create | update <id> | test-create | test-update <id>]
// Прод WF-071: 6cm9YDHH6aOsUPcF · тест: bltiWpdINvL1Gjpz (кличе тест-копію WF-070 0UV2H7DGlTq4CL0u)
// Сет K4 (20.12.2026, дизайн vault Agents/01_Content_Agent/Post_Photos_Set_K4_Design_2026-12-20.md):
// «[TravelLab] Post Photos (sub)» (WF-071) — ЄДИНА точка «у поста бракує фото → агент» для звичайних постів.
// Кличуть: WF-055 (історія / пост про готель з голосового), WF-051 Buffer Filler, WF-053 Data Answer — після свого
// tl_pick_media_ranked (фото готелю Іри за hotel_id); WF-046 — коли Іра пише «не той готель» (redo).
//
// Вхід:  { plan_id, need?, have_ids?: [media_id], text? }            — звичайний виклик (до tl_add_version)
//        { plan_id, redo: { comment_id, comment, author_tg_id } }      — «не той готель / не те місце» (сам робить нову версію)
// Вихід: { ok, media_ids, added_ids, need, item: {name, kind}, found_text, note }
//
// Порядок: що вже є (have_ids) → свої фото Іри за hotel_id → її бібліотека за напрямком / темою (destination + теги + опис,
// напр. «Tanzania Safari» для поста про сафарі) → знайдені агентом раніше (FND з тією ж назвою) → бракує → WF-070
// (готель → офіційний сайт з перевіркою назви; напрямок / тема → Pixabay за тегами; запасне — Openverse).
// «Що шукати» визначає gpt-4.1-mini за текстом поста (hotel | place | theme). Знайдене = media FND-… (hotel_id NULL).
// Агент фото — безкоштовний бонус Іри (у КП не закладаємо). Instagram не скрейпимо. Відео не шукаємо.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAME_JS, SIBLINGS_JS, SRC_JS, POOL_JS, URLJS, USED_JS, usedPlansUrl, mediaAllUrl, hashBody } from './photo_shared.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const mode = process.argv[2] || 'dump'
const isTest = mode.startsWith('test-')
const CFG = {
  supabase: { id: 'oj5JHcgmtpi0FPHx', name: 'Travel Lab Test' },
  telegram: { id: process.env.TL_TG_CRED_ID || 'n0IdHhMlzZgnnc7K', name: 'TravelLab Ira Bot' },
  openai: { id: 'W0SZsbrcQTP4Dcjx', name: 'n8n_easypanel_p2p_mira' },
  webhookAuth: { id: 'mO62EQmnKHlk93GW', name: 'TravelLab Approve Webhook' },
  // WF-070 агент пошуку (build_collection.mjs); тест — копія
  photosId: process.env.TL_COLLECTION_PHOTOS_ID || (isTest ? '0UV2H7DGlTq4CL0u' : 'iQJL9LRtJl7G8Xmw'),
}
const sb = { supabaseApi: CFG.supabase }
const tgc = { credentials: { telegramApi: CFG.telegram } }
const node = (name, type, typeVersion, x, parameters, extra = {}) => {
  const { y = 0, ...rest } = extra
  return { id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, type, typeVersion, position: [x, y], parameters, ...rest }
}
const Y = 200
const code = (name, x, jsCode, extra = {}) => node(name, 'n8n-nodes-base.code', 2, x, { jsCode }, { executeOnce: true, ...extra })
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
  }, { credentials: sb, onError: 'continueRegularOutput', executeOnce: true, ...r })
}
const ifNode = (name, x, leftValue, extra = {}) => node(name, 'n8n-nodes-base.if', 2.2, x, {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, combinator: 'and',
    conditions: [{ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), leftValue, rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }] },
  options: {},
}, extra)
const to = (...names) => ({ main: [names.map((n) => ({ node: n, type: 'main', index: 0 }))] })
// T2: апка рахує відбитки нових фото (media.phash / dup_of); збій / стара апка → далі за media_id
const hashNode = (name, x, extra = {}) => node(name, 'n8n-nodes-base.httpRequest', 4.2, x, {
  method: 'POST', url: "={{ $('Code - Config').first().json.mini_app_url + '/api/publish' }}", authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
  sendBody: true, specifyBody: 'json', jsonBody: hashBody, options: { timeout: 70000, response: { response: { fullResponse: true, neverError: true } } },
}, { credentials: { httpHeaderAuth: CFG.webhookAuth }, onError: 'continueRegularOutput', executeOnce: true, ...extra })
const branches = (t, f) => ({ main: [t ? [{ node: t, type: 'main', index: 0 }] : [], f ? [{ node: f, type: 'main', index: 0 }] : []] })

const C = "$('Code - Config').first().json"
const NONE = '00000000-0000-0000-0000-000000000000'

const config = `// Налаштування + вхід від викликача
const s = {};
for (const x of $('Supabase - Get Settings').all().map(i => i.json)) if (x && x.key) s[x.key] = x.value;
const inp = $('Execute Workflow Trigger').first().json || {};
return [{ json: { inp, plan_id: inp.plan_id || null, supabase_url: String(s.supabase_url || '').replace(/\\/$/, ''), mini_app_url: String(s.mini_app_url || '').replace(/\\/$/, ''),
  admin_chat_id: String(s.admin_chat_id || ''), ira_chat_id: String(s.ira_chat_id || '') } }];`

// скільки фото потрібно посту (те саме правило, що в Buffer Filler / Data Answer, але без умови «є готель»)
const NEED_JS = `const slotNeed = (p) => (['video', 'template', 'collection'].includes(p.pillar) || ['reel', 'stories'].includes(p.slot_type)) ? 0 : (p.platform === 'instagram' && String(p.slot_type || '').includes('carousel')) ? 3 : 1;`

const needCode = `// Пост → скільки фото треба і що вже є; redo («не той готель») → які FND відкинути
${NAME_JS}
${USED_JS}
${NEED_JS}
const c = ${C};
const inp = c.inp;
const one = (n) => { try { const j = $(n).first().json; return j && j.statusCode === 200 && Array.isArray(j.body) ? j.body[0] || null : null; } catch (e) { return null; } };
const plan = one('HTTP - Get Plan');
if (!plan) return [{ json: { go: false, fail: 'пост не знайдено: ' + inp.plan_id } }];
const ver = one('HTTP - Get Version');
const story = one('HTTP - Get Story');
const tour = one('HTTP - Get Tour');
const mb = ($('HTTP - Get Media').first().json || {}).body;
const media = Array.isArray(mb) ? mb.filter(m => m && m.storage_path) : [];
const ok = new Set(media.filter(m => !(m.tags || []).includes('rejected')).map(m => m.media_id));
// T2: кадри, що вже стоять в інших постах цієї платформи (у роботі / опубліковані за REPEAT_DAYS), і дублі всередині поста — не беремо
const byId = Object.fromEntries(media.map(m => [m.media_id, m]));
const ub = ($('HTTP - Get Used').first().json || {}).body;
const busy = usedKeys(Array.isArray(ub) ? ub : [], byId, { plan_id: plan.id, platform: plan.platform });
const text = String(inp.text || (ver && ver.text) || (story && story.transcript_clean) || '').slice(0, 2500);
const redo = inp.redo && typeof inp.redo === 'object' ? inp.redo : null;
const isFnd = (id) => String(id || '').startsWith('FND-');
let need, have, reject = [], slideIdx = null, item = null, why = '', dropped = [];
const N_MODE_REDO = !!redo;
const col = ver && ver.render_params && ver.render_params.collection;
if (redo && col && Array.isArray(col.slides)) {
  // підбірка: пункт — за назвою в коментарі; не названо, а знайдені фото лише в одному пункті — він
  const withFnd = col.slides.map((s, i) => ({ s, i })).filter(x => (x.s.media_ids || []).some(isFnd));
  const named = withFnd.filter(x => nameIn(redo.comment, x.s.name) || nameTokens(x.s.name).some(t => t.length >= 4 && fold(redo.comment).includes(t)));
  const hit = named[0] || (withFnd.length === 1 ? withFnd[0] : null);
  if (!hit) why = withFnd.length ? 'не зрозумів, про який пункт підбірки йдеться — напиши назву: «' + withFnd[0].s.name + ' — не той готель»' : 'у підбірці немає фото від агента';
  else {
    slideIdx = hit.i;
    reject = (hit.s.media_ids || []).filter(isFnd);
    have = (hit.s.media_ids || []).filter(id => !isFnd(id) && ok.has(id));
    need = 4;
    item = { name: hit.s.name, place: !!hit.s.place };
  }
} else if (redo) {
  const ids = (ver && ver.media_ids) || [];
  reject = ids.filter(isFnd);
  if (!reject.length) why = 'у пості немає фото від агента — свої фото Іри агент не міняє';
  have = ids.filter(id => !isFnd(id) && ok.has(id));
  need = Math.max(ids.length, slotNeed(plan));
} else {
  need = inp.need === undefined || inp.need === null ? slotNeed(plan) : Math.max(0, Math.min(10, Number(inp.need) || 0));
  // T2: ranked від викликача може містити той самий кадр двічі (MED-099 = MED-100) або фото з іншого поста — такі геть
  have = (Array.isArray(inp.have_ids) ? inp.have_ids : []).filter(id => ok.has(id));
  dropped = have.filter(id => busy.has(keyOfId(id, byId)));
}
have = uniqByKey(have || [], byId, N_MODE_REDO ? [] : [...busy.keys()]);
const go = !why && need > have.length;
return [{ json: { go, mode: redo ? 'redo' : 'post', why, plan, ver, story, tour, text, need: need || 0, have, reject, slide_idx: slideIdx, item, redo, busy: [...busy.keys()], dropped,
  reject_ids_sql: reject.length ? reject.join(',') : 'NONE' } }];`

const topicPrompt = `={{ JSON.stringify((() => {
  const N = $('Code - Need').first().json;
  const hotels = $('Supabase - Get Hotels').all().map(i => i.json);
  const h = N.plan && N.plan.hotel_id ? hotels.find(x => x.hotel_id === N.plan.hotel_id) : null;
  const ctx = [
    h ? 'Пост про готель «' + h.name + '» (' + [h.city, h.country].filter(Boolean).join(', ') + ') — kind = "hotel", name = ця назва.' : '',
    N.item ? 'Пункт підбірки: «' + N.item.name + '» — kind = "' + (N.item.place ? 'place' : 'hotel') + '".' : '',
    N.story && N.story.destination ? 'Напрямок історії: ' + N.story.destination + '.' : '',
    N.tour ? 'Тур: ' + N.tour.title + ' — ' + (N.tour.destination || '') + '.' : ''
  ].filter(Boolean).join(' ');
  return { model: 'gpt-4.1-mini', input: 'Пост luxury travel-агенції для Instagram. Визнач, ЩО має бути на фото до нього. ' + ctx +
    ' Варіанти kind: "hotel" — пост про конкретний готель (його назва є в тексті); "place" — про напрямок, острів чи країну загалом; "theme" — про досвід чи активність (сафарі, дайвінг, винний тур, виставка…) у певному місці.' +
    '\\nТекст поста:\\n<<<\\n' + String(N.text || '').slice(0, 1800) + '\\n>>>\\n' +
    'Поверни СТРОГО JSON: {"kind": "hotel|place|theme", "name": "для готелю — офіційна назва латиницею; для місця чи теми — коротко українською (напр. «Сафарі в Танзанії»)", "country": "країна англійською або null", "city": "курорт / регіон / острів англійською або null", "q_en": "англійський запит для фотостоку, 2–4 слова (тема + місце, напр. safari Tanzania)", "must": ["2–6 англійських слів у нижньому регістрі, хоч одне з яких точно буде в тегах правильного фото: для теми — КОНКРЕТНИЙ предмет (whale shark; safari, elephant, lion), без загальних ocean / sea / nature / travel / beach; для місця — назва місця й країни"]}' };
})()) }}`

const poolCode = `// Тема поста → що вже є в бібліотеці Іри → кому шукати (WF-070). T2: лише кадри, яких ще нема в цьому та інших постах
${POOL_JS}
${USED_JS}
${NAME_JS}
${SIBLINGS_JS}
${SRC_JS}
const c = ${C};
const N = $('Code - Need').first().json;
const r = $('OpenAI - Topic').first().json;
let txt = '';
try { for (const o of (r.body && r.body.output) || []) for (const x of o.content || []) if (x.type === 'output_text') txt += x.text; } catch (e) {}
let tp = {};
try { const m = txt.match(/\\{[\\s\\S]*\\}/); tp = m ? JSON.parse(m[0]) : {}; } catch (e) { tp = {}; }
const hotels = Object.fromEntries($('Supabase - Get Hotels').all().map(i => i.json).filter(h => h && h.hotel_id).map(h => [h.hotel_id, h]));
const all = (($('HTTP - Get Media').first().json || {}).body || []).filter(m => m && m.storage_path && (!m.type || m.type === 'photo'));
const rejectSet = new Set(N.reject || []);
const busy = new Set(N.busy || []);
const media = all.filter(m => !rejectSet.has(m.media_id) && !isRejected(m) && !busy.has(photoKey(m)));
const byIdAll = Object.fromEntries(all.map(m => [m.media_id, m]));
// що саме на фото
let it;
const h0 = N.plan.hotel_id ? hotels[N.plan.hotel_id] : null;
if (N.item) {
  const h = Object.values(hotels).find(x => fold(x.name) === fold(N.item.name)) || null;
  it = { name: N.item.name, hotel_id: h ? h.hotel_id : null, kind: N.item.place ? 'place' : 'hotel', country: h ? h.country : tp.country || null, city: h ? h.city : tp.city || null, website: h ? h.website : null };
} else if (h0) {
  it = { name: h0.name, hotel_id: h0.hotel_id, kind: 'hotel', country: h0.country, city: h0.city, website: h0.website || null };
} else {
  let kind = ['hotel', 'place', 'theme'].includes(tp.kind) ? tp.kind : 'place';
  const name = String(tp.name || (N.story && N.story.destination) || (N.tour && N.tour.destination) || '').trim();
  const h = kind === 'hotel' && name ? Object.values(hotels).find(x => x.name && (nameIn(x.name, name) || nameIn(name, x.name))) || null : null;
  if (kind === 'hotel' && !name) kind = 'place';
  it = { name: h ? h.name : name || 'travel', hotel_id: h ? h.hotel_id : null, kind, country: h ? h.country : tp.country || null, city: h ? h.city : tp.city || null, website: h ? h.website || null : null };
}
const must = [...new Set((Array.isArray(tp.must) ? tp.must : []).map(w => fold(w)).filter(w => w.length >= 3))];
const place = [...new Set([...(PLACE_AL[fold(it.country)] || (it.country ? [fold(it.country)] : [])), ...(it.city ? [fold(it.city)] : []), ...(it.kind === 'place' ? nameTokens(it.name).filter(t => t.length >= 4) : [])])].filter(Boolean);
// тема: лише предметні слова (safari, elephant…), без назв місць — інакше пляжі Занзібару пройдуть як «сафарі»
const subj = must.filter(w => !place.some(p => p.includes(w) || w.includes(p)));
// 1) свої фото готелю + знайдені раніше з тією ж назвою + (для напрямку) фото Іри з готелів країни
const base = poolFor({ name: it.name, said: it.name, hotel_id: it.hotel_id, place: it.kind === 'place' }, media, hotels);
// 2) бібліотека Іри без готелю (острови, «Tanzania Safari»…): напрямок у destination; для теми — ще й слово теми в destination / тегах / описі
let lib = [];
if (it.kind !== 'hotel') {
  lib = media.filter(m => !m.hotel_id && m.quality !== 'agent_found' && m.destination).map(m => {
    const d = fold(m.destination), tg = fold((m.tags || []).join(' ') + ' ' + (m.description || ''));
    const pHit = place.length ? place.some(w => d.includes(w)) : false;
    const tD = subj.filter(w => d.includes(w)).length, tT = subj.filter(w => tg.includes(w)).length;
    const okM = it.kind === 'theme' ? (tD + tT > 0 && (pHit || !place.length)) : pHit;
    return okM ? { m, score: tD * 3 + tT + (pHit ? 2 : 0) - (m.usage_count || 0) * 0.2 } : null;
  }).filter(Boolean).sort((a, b) => b.score - a.score).map(x => x.m);
}
const own = base.filter(m => m.hotel_id === it.hotel_id && it.hotel_id);
const ordered = [], seen = new Set((N.have || []).map(id => keyOfId(id, byIdAll)));
for (const m of [...own, ...lib, ...base]) { const k = photoKey(m); if (!seen.has(k)) { seen.add(k); ordered.push(m); } }
const take = Math.max(0, N.need - N.have.length);
const picks = ordered.slice(0, take);
const gap = take - picks.length;
const siblings = it.kind === 'hotel' ? siblingsOf(it.name, it.city, hotels) : [];
const exclude = all.filter(m => m.quality === 'agent_found' && m.destination && norm(m.destination) === norm(it.name)).map(m => (String(m.description || '').match(/https?:\\/\\/\\S+$/) || [''])[0]).filter(Boolean);
const exclude_hosts = N.mode === 'redo' && it.kind === 'hotel' ? [...new Set(all.filter(m => rejectSet.has(m.media_id)).map(srcHost).filter(h => h && h !== 'pixabay.com'))] : [];
const job = { key: 'post', name: it.name, country: it.country, city: it.city, kind: it.kind, place: it.kind !== 'hotel', q_en: tp.q_en || null, must, siblings,
  website: it.website, need: Math.min(5, gap), supabase_url: c.supabase_url, exclude, exclude_hosts };
return [{ json: { go: gap > 0, item: it, picks: picks.map(m => m.media_id), lib_used: picks.filter(m => lib.includes(m)).length, job, topic: tp } }];`

const outCode = `// Підсумок: фото для поста (або нова сітка пункту підбірки) + рядок для «Готово ✨»
${SRC_JS}
${USED_JS}
const c = ${C};
const N = $('Code - Need').first().json;
let P = null; try { P = $('Code - Pool').first().json; } catch (e) { P = null; }
let ex = null; try { ex = $('Execute - Find Photos').first().json; } catch (e) { ex = null; }
let media = (($('HTTP - Get Media').first().json || {}).body || []);
try { const a = $('HTTP - Get Media (after)').first().json; if (a && a.statusCode === 200 && Array.isArray(a.body)) media = a.body; } catch (e) {}
const byId = Object.fromEntries(media.map(m => [m.media_id, m]));
const added = ex && Array.isArray(ex.added) ? ex.added : [];
// T2: агент міг знайти той самий кадр, що вже є (інший файл) — після хешування апкою dup_of це покаже; поки — за media_id
const ids = uniqByKey([...(N.have || []), ...((P && P.picks) || []), ...added], byId, N.mode === 'redo' ? [] : (N.busy || [])).slice(0, N.need || 0);
const name = (P && P.item && P.item.name) || (N.item && N.item.name) || '';
// домени знайденого: нове (від WF-070) + раніше знайдене, що пішло в пост
const hosts = [...new Set([...((ex && ex.hosts) || []), ...ids.filter(id => String(id).startsWith('FND-') && byId[id]).map(id => srcHost(byId[id]))].filter(Boolean))];
const fnd = ids.filter(id => String(id).startsWith('FND-')).length;
const note = (ex && ex.note) || '';
if (N.fail) return [{ json: { ok: false, media_ids: N.have || [], added_ids: [], need: N.need || 0, found_text: '', note: N.fail, mode: 'post' } }];
let found_text = '';
if (N.fail) found_text = '';
else if (N.why) found_text = '📷 ' + N.why;
else if (fnd) found_text = '📷 Фото підібрав агент (у твоїй бібліотеці не було): ' + (name ? name + ' — ' : '') + (hosts.join(', ') || 'сайт') + ' (' + fnd + '). Глянь, чи пасують; не те — напиши коментарем «не той готель» / «не те місце».';
else if (N.go && ids.length < (N.need || 0)) found_text = '📷 ' + (ids.length ? 'Бракує ще ' + ((N.need || 0) - ids.length) + ' фото' : 'Пост поки без фото') + (name ? ' для «' + name + '»' : '') + ': перевірених кадрів не знайшов' + (note ? ' (' + note + ')' : '') + '. Додай своє в апці.';
// strict (T2): викликач бере media_ids як є, навіть порожні — не підставляє свій ranked з повторами
const out = { ok: !N.fail, strict: true, dropped: N.dropped || [], media_ids: ids, added_ids: added, need: N.need || 0, have: (N.have || []).length, lib_used: (P && P.lib_used) || 0,
  item: P ? { name, kind: P.item.kind } : null, hosts, found_text, note: N.fail || N.why || note, mode: N.mode };
if (N.mode === 'redo') {
  const ver = N.ver || {};
  let rp = null, mids = null;
  const col = ver.render_params && ver.render_params.collection;
  if (col && N.slide_idx !== null && N.slide_idx !== undefined) {
    const slides = col.slides.map((s, i) => i === N.slide_idx ? { ...s, media_ids: ids.slice(0, 4) } : s);
    // T2: обкладинку не дублюємо першим фото першого пункту — беремо останнє з найбагатшої сітки (≥ 2), інакше без фото
    let coverId = col.cover && col.cover.media_id && !(N.reject || []).includes(col.cover.media_id) ? col.cover.media_id : null;
    if (!coverId) { const rich = slides.reduce((b, s, k) => ((s.media_ids || []).length > (slides[b].media_ids || []).length ? k : b), 0); const l = slides[rich].media_ids || []; if (l.length >= 2) { coverId = l[l.length - 1]; slides[rich] = { ...slides[rich], media_ids: l.slice(0, -1) }; } }
    rp = { ...ver.render_params, collection: { ...col, cover: { ...col.cover, media_id: coverId }, slides } };
    mids = [coverId, ...slides.map(s => s.media_ids[0] || null)].filter(Boolean);
  } else if (!col) mids = ids;
  out.changed = !N.why && !N.fail;
  out.rpc = out.changed ? { p_content_plan_id: N.plan.id, p_text: null, p_trigger: 'photo_edit', p_expected_version_no: Number(N.plan.version_no || 0), p_comment_id: (N.redo || {}).comment_id || null,
    p_media_ids: mids || [], p_render_params: rp, p_prompt_version: 'photo_agent_redo (K4)', p_review_status: 'ready_for_review' } : null;
  out.chat_id = String((N.redo || {}).author_tg_id || c.ira_chat_id || '');
  out.url = c.mini_app_url ? c.mini_app_url + '/?startapp=post_' + N.plan.id : '';
  out.admin_chat_id = c.admin_chat_id;
  out.supabase_url = c.supabase_url;
  out.plan_id = N.plan.id;
}
return [{ json: out }];`

const redoMsg = `// «Не той готель» → що вийшло: Ірі (автору коментаря) коротко; збій — пост назад у «на перевірці» і Владу
const o = $('Code - Out').first().json;
const v = (() => { try { return $('HTTP - Redo Version').first().json; } catch (e) { return null; } })();
const ok = !!(o.changed && v && v.statusCode >= 200 && v.statusCode < 300);
const name = o.item && o.item.name ? '«' + o.item.name + '»' : '';
let text;
if (ok) text = (o.added_ids.length || o.hosts.length ? '🔄 Замінив фото ' + name + ' — ' + (o.hosts.join(', ') || 'нове джерело') + '. Глянь, чи тепер той.' : '🔄 Прибрав фото ' + name + ', що не підходили. Інших перевірених кадрів не знайшов' + (o.note ? ' (' + o.note + ')' : '') + ' — додай своє в апці.');
else text = o.changed ? 'Не вийшло замінити фото 🙈 Влад подивиться.' : (o.note || 'Фото не міняв.');
const admin = ok ? '' : '⚠️ Post Photos redo ' + o.plan_id + ': ' + (o.changed ? 'версія не записалась ' + JSON.stringify((v && v.body) || '').slice(0, 200) : o.note);
return [{ json: { ok, chat_id: o.chat_id, url: o.url, text, admin_text: admin, admin_chat_id: o.admin_chat_id, supabase_url: o.supabase_url, plan_id: o.plan_id } }];`

const nodes = [
  node('Execute Workflow Trigger', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, 0, { inputSource: 'passthrough' }),
  getAll('Supabase - Get Settings', 220, 'settings'),
  code('Code - Config', 440, config),
  rest('HTTP - Get Plan', 660, 'GET', `={{ ${C}.supabase_url }}/rest/v1/content_plan?id=eq.{{ ${C}.plan_id || '${NONE}' }}&select=*`, null),
  rest('HTTP - Get Version', 880, 'GET', `={{ ${C}.supabase_url }}/rest/v1/post_versions?id=eq.{{ (($('HTTP - Get Plan').first().json.body || [])[0] || {}).current_version_id || '${NONE}' }}&select=id,version_no,text,media_ids,render_params`, null),
  rest('HTTP - Get Story', 1100, 'GET', `={{ ${C}.supabase_url }}/rest/v1/story_queue?id=eq.{{ (($('HTTP - Get Plan').first().json.body || [])[0] || {}).story_id || '${NONE}' }}&select=id,title,destination,hotel_id,transcript_clean`, null),
  rest('HTTP - Get Tour', 1320, 'GET', `={{ ${C}.supabase_url }}/rest/v1/tours?tour_id=eq.{{ encodeURIComponent((($('HTTP - Get Plan').first().json.body || [])[0] || {}).tour_id || 'none') }}&select=tour_id,title,destination,hotel_id`, null),
  getAll('Supabase - Get Hotels', 1540, 'hotels'),
  hashNode('HTTP - Hash Photos', 1650, { y: Y / 2 }),
  rest('HTTP - Get Media', 1760, 'GET', mediaAllUrl(`${C}.supabase_url`), null),
  rest('HTTP - Get Used', 1870, 'GET', usedPlansUrl(`${C}.supabase_url`), null, { y: Y / 2 }),
  code('Code - Need', 1980, needCode),
  // redo: старі знайдені фото пункту → тег rejected (не видаляємо — оборотно; пул їх більше не бере)
  rest('HTTP - Reject FND', 2200, 'PATCH', `={{ ${C}.supabase_url }}/rest/v1/media?media_id=in.({{ $json.reject_ids_sql }})&quality=eq.agent_found`,
    `={{ JSON.stringify({ tags: ['rejected'] }) }}`),
  ifNode('IF - Go?', 2420, "={{ $('Code - Need').first().json.go }}"),
  node('OpenAI - Topic', 'n8n-nodes-base.httpRequest', 4.2, 2640, {
    method: 'POST', url: 'https://api.openai.com/v1/responses', authentication: 'predefinedCredentialType', nodeCredentialType: 'openAiApi',
    sendBody: true, specifyBody: 'json', jsonBody: topicPrompt,
    options: { timeout: 60000, response: { response: { fullResponse: true, neverError: true } } },
  }, { credentials: { openAiApi: CFG.openai }, onError: 'continueRegularOutput', executeOnce: true, y: -Y }),
  code('Code - Pool', 2860, poolCode, { y: -Y }),
  ifNode('IF - Search?', 3080, '={{ $json.go }}', { y: -Y }),
  code('Code - Job', 3300, `return [{ json: $('Code - Pool').first().json.job }];`, { y: -Y * 1.5 }),
  node('Execute - Find Photos', 'n8n-nodes-base.executeWorkflow', 1.2, 3520, {
    source: 'database', workflowId: { __rl: true, value: CFG.photosId, mode: 'id' }, mode: 'once', options: { waitForSubWorkflow: true },
  }, { onError: 'continueRegularOutput', y: -Y * 1.5 }),
  hashNode('HTTP - Hash Photos (after)', 3600, { y: -Y * 2 }),
  rest('HTTP - Get Media (after)', 3680, 'GET', mediaAllUrl(`${C}.supabase_url`), null, { y: -Y * 2 }),
  code('Code - Out', 3740, outCode),
  ifNode('IF - Redo?', 3960, "={{ $json.mode === 'redo' }}"),
  code('Code - Return', 4180, `return [{ json: $('Code - Out').first().json }];`, { y: -Y }),
  // redo: нова версія (той самий текст, інші фото), коментар → applied (tl_add_version сам)
  rest('HTTP - Redo Version', 4180, 'POST', `={{ $json.supabase_url }}/rest/v1/rpc/tl_add_version`,
    `={{ JSON.stringify($json.rpc || { p_content_plan_id: '${NONE}' }) }}`, { prefer: 'return=representation', y: Y }),
  code('Code - Redo Msg', 4400, redoMsg, { y: Y }),
  // якщо версії нема — пост не лишаємо в «переробляється»
  rest('HTTP - Redo Revert', 4620, 'PATCH', `={{ $json.supabase_url }}/rest/v1/content_plan?id=eq.{{ $json.plan_id || '${NONE}' }}&review_status=eq.regenerating`,
    `={{ JSON.stringify({ review_status: 'ready_for_review', review_note: ('фото: ' + ($json.text || '')).slice(0, 300), updated_at: $now.toISO() }) }}`, { y: Y }),
  node('Telegram - Redo Reply', 'n8n-nodes-base.telegram', 1.2, 4840, {
    chatId: "={{ $('Code - Redo Msg').first().json.chat_id }}", text: "={{ $('Code - Redo Msg').first().json.text }}", replyMarkup: 'inlineKeyboard',
    inlineKeyboard: { rows: [{ row: { buttons: [{ text: '👀 Глянути пост', additionalFields: { web_app: { url: "={{ $('Code - Redo Msg').first().json.url }}" } } }] } }] },
    additionalFields: { appendAttribution: false, disable_web_page_preview: true },
  }, { ...tgc, onError: 'continueRegularOutput', executeOnce: true, y: Y }),
  ifNode('IF - Redo Admin?', 5060, "={{ !!$('Code - Redo Msg').first().json.admin_text }}", { y: Y }),
  node('Telegram - Redo Admin', 'n8n-nodes-base.telegram', 1.2, 5280, {
    chatId: "={{ $('Code - Redo Msg').first().json.admin_chat_id }}", text: "={{ $('Code - Redo Msg').first().json.admin_text }}",
    additionalFields: { appendAttribution: false, disable_web_page_preview: true },
  }, { ...tgc, onError: 'continueRegularOutput', executeOnce: true, y: Y }),
]
const connections = {
  'Execute Workflow Trigger': to('Supabase - Get Settings'),
  'Supabase - Get Settings': to('Code - Config'),
  'Code - Config': to('HTTP - Get Plan'),
  'HTTP - Get Plan': to('HTTP - Get Version'),
  'HTTP - Get Version': to('HTTP - Get Story'),
  'HTTP - Get Story': to('HTTP - Get Tour'),
  'HTTP - Get Tour': to('Supabase - Get Hotels'),
  'Supabase - Get Hotels': to('HTTP - Hash Photos'),
  'HTTP - Hash Photos': to('HTTP - Get Media'),
  'HTTP - Get Media': to('HTTP - Get Used'),
  'HTTP - Get Used': to('Code - Need'),
  'Code - Need': to('HTTP - Reject FND'),
  'HTTP - Reject FND': to('IF - Go?'),
  'IF - Go?': branches('OpenAI - Topic', 'Code - Out'),
  'OpenAI - Topic': to('Code - Pool'),
  'Code - Pool': to('IF - Search?'),
  'IF - Search?': branches('Code - Job', 'Code - Out'),
  'Code - Job': to('Execute - Find Photos'),
  'Execute - Find Photos': to('HTTP - Hash Photos (after)'),
  'HTTP - Hash Photos (after)': to('HTTP - Get Media (after)'),
  'HTTP - Get Media (after)': to('Code - Out'),
  'Code - Out': to('IF - Redo?'),
  'IF - Redo?': branches('HTTP - Redo Version', 'Code - Return'),
  'HTTP - Redo Version': to('Code - Redo Msg'),
  'Code - Redo Msg': to('HTTP - Redo Revert'),
  'HTTP - Redo Revert': to('Telegram - Redo Reply'),
  'Telegram - Redo Reply': to('IF - Redo Admin?'),
  'IF - Redo Admin?': branches('Telegram - Redo Admin', null),
}

const wf = { name: (isTest ? '[TEST] ' : '') + '[TravelLab] Post Photos (sub) · агент фото для постів', nodes, connections, settings: { executionOrder: 'v1', timezone: 'Europe/Kyiv' } }
if (!isTest) writeFileSync(join(here, 'post_photos.json'), JSON.stringify(wf, null, 2))
if (mode === 'dump') { console.log('dumped', nodes.length, 'nodes → n8n/post_photos.json'); process.exit(0) }

const mcp = JSON.parse(readFileSync(join(here, '..', '..', '..', '.mcp.json'), 'utf8'))
const env = (mcp.mcpServers || mcp)['n8n-mcp'].env
const base = env.N8N_API_URL.replace(/\/$/, '')
const api = base.endsWith('/api/v1') ? base : base + '/api/v1'
const headers = { 'X-N8N-API-KEY': env.N8N_API_KEY, 'Content-Type': 'application/json' }
const id = mode.endsWith('update') ? process.argv[3] : null
if (mode.endsWith('update') && !id) throw new Error('update <id>  (прод WF-071 / тест — див. vault WF-071.md)')
const r = await fetch(id ? `${api}/workflows/${id}` : `${api}/workflows`, { method: id ? 'PUT' : 'POST', headers, body: JSON.stringify(wf) })
const t = await r.text()
let j = null
try { j = JSON.parse(t) } catch {}
console.log(r.status, j ? `${j.id} ${j.name} active=${j.active}` : t.slice(0, 500))
