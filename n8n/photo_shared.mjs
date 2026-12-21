// Спільний JS (рядки для Code-вузлів n8n) агента фото: WF-069 Collection Build, WF-070 агент пошуку, WF-071 Post Photos.
// Сет K4 (20.12.2026): одна копія логіки «що вже є у Іри» + перевірка назви готелю / країни + сусіди + домен джерела.
// Увага: це текст коду для пісочниці n8n (без глобального URL) — екранування як у шаблонних рядках білдерів.

export const URLJS = `// без глобального URL (пісочниця n8n): хост і абсолютна адреса регулярками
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

// Назви: без діакритики й службових слів; «W» (1–2 літери) — лише цілим словом, решта — підрядком (і в злитому тексті: costanavarino)
export const NAME_JS = `// перевірка назви готелю / місця в тексті
const GENERIC = new Set(['hotel', 'hotels', 'resort', 'resorts', 'spa', 'the', 'and', 'by', 'a', 'an', 'of', 'at', 'de', 'la', 'le', 'el', 'all', 'inclusive', 'suites', 'luxury', 'collection', 'готель', 'курорт']);
const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').replace(/[’ʼ']/g, '').replace(/[^a-z0-9а-яіїєґ]+/g, ' ').trim();
const nameTokens = (s) => fold(s).split(' ').filter(w => w && !GENERIC.has(w));
const hasToken = (f, t) => t.length <= 2 ? (' ' + f + ' ').includes(' ' + t + ' ') : (f.includes(t) || f.replace(/ /g, '').includes(t));
const nameIn = (text, name) => { const toks = nameTokens(name); const f = fold(text); return toks.length > 0 && toks.every(t => hasToken(f, t)); };
const PLACE_AL = { greece: ['greece', 'greek', 'hellas', 'messinia', 'peloponnese', 'navarino', 'pylos', 'kalamata', 'crete', 'corfu', 'rhodes', 'mykonos', 'santorini', 'halkidiki'],
  tanzania: ['tanzania', 'zanzibar', 'serengeti', 'ngorongoro', 'arusha', 'kilimanjaro', 'mnemba', 'pemba'], maldives: ['maldives', 'maldivian', 'atoll'],
  mauritius: ['mauritius'], seychelles: ['seychelles', 'mahe', 'praslin', 'la digue'], 'sri lanka': ['sri lanka', 'ceylon'], italy: ['italy', 'italia', 'sardinia', 'sardegna', 'sicily', 'tuscany', 'amalfi'],
  uae: ['uae', 'dubai', 'abu dhabi', 'emirates'], thailand: ['thailand', 'phuket', 'samui', 'krabi'], indonesia: ['indonesia', 'bali'], kenya: ['kenya', 'masai mara'],
  morocco: ['morocco', 'marrakech'], 'french polynesia': ['polynesia', 'bora bora', 'tahiti', 'moorea'], 'costa rica': ['costa rica'] };
// країна / курорт у тексті сторінки: псевдоніми країни + місто; нічого не відомо → не перевіряємо
const placeIn = (text, country, city) => {
  const f = fold(text);
  const c = fold(country);
  const words = [...(PLACE_AL[c] || (c ? [c] : [])), ...(city ? [fold(city)] : [])].filter(Boolean);
  return !words.length || words.some(w => f.includes(w));
};
// чужий готель того ж курорту в адресі / alt картинки (унікальні слова сусіда ≥ 4 літер: «westin» для W, «aria» для Ikos Odisia)
const siblingHit = (text, sibs, myName) => {
  const mine = new Set(nameTokens(myName));
  const f = ' ' + fold(text) + ' ';
  return (sibs || []).some(s => { const u = nameTokens(s).filter(t => t.length >= 4 && !mine.has(t)); return u.length > 0 && u.every(t => t.length >= 5 ? f.includes(t) : f.includes(' ' + t + ' ')); });
};`

// Сусіди: інші готелі з бази з тим самим містом / курортом або зі спільними ≥ 2 значущими словами назви
export const SIBLINGS_JS = `const siblingsOf = (name, city, hotels) => {
  const t = new Set(nameTokens(name));
  const me = nameTokens(name).join(' ');
  return Object.values(hotels || {}).filter(h => h && h.name && nameTokens(h.name).join(' ') !== me
    && ((city && h.city && fold(h.city) === fold(city)) || nameTokens(h.name).filter(w => t.has(w)).length >= 2)).map(h => h.name).slice(0, 8);
};`

// Домен джерела знайденого фото — з description рядка media (формати WF-070 з 19.12 і K4)
export const SRC_JS = `const srcHost = (m) => {
  const d = String((m && m.description) || '');
  const site = d.match(/Сайт готелю\\s+(\\S+)/); if (site) return site[1];
  const src = d.match(/джерело\\s+(\\S+)/); if (src) return src[1];
  if (/pixabay/i.test(d)) return 'pixabay.com';
  const u = (d.match(/https?:\\/\\/\\S+$/) || [''])[0];
  return ((u.match(/^https?:\\/\\/([^/?#]+)/i) || [])[1] || '').replace(/^www\\./i, '').toLowerCase();
};`

// Фото пункту по порядку пріоритету: свої Іри (hotel_id) → знайдені/острівні з цією назвою (destination) →
// для напрямку ще й фото Іри з готелів цієї країни (по черзі з різних готелів — щоб сітка не була з одного готелю).
// K4: фото з тегом rejected («не той готель» від Іри) не беремо ніколи.
export const POOL_JS = `const norm = (s) => String(s || '').toLowerCase().replace(/[’ʼ']/g, '').replace(/\\s+/g, ' ').trim();
const PLACE = [['мальдів', 'maldives'], ['сейшел', 'seychelles'], ['маврик', 'mauritius'], ['занзібар', 'tanzania'], ['zanzibar', 'tanzania'], ['танзан', 'tanzania'],
  ['шрі-ланк', 'sri lanka'], ['шрі ланк', 'sri lanka'], ['шри-ланк', 'sri lanka'], ['греці', 'greece'], ['корфу', 'greece'], ['пелопоннес', 'greece'], ['бора-бора', 'french polynesia'],
  ['полінез', 'french polynesia'], ['сардин', 'italy'], ['італі', 'italy'], ['оае', 'uae'], ['дубай', 'uae'], ['таїланд', 'thailand'], ['балі', 'indonesia'], ['кені', 'kenya'], ['марокко', 'morocco']];
const countryOf = (name) => { const n = norm(name); const hit = PLACE.find(([k]) => n.includes(k)); return hit ? hit[1] : n; };
const isRejected = (m) => Array.isArray(m && m.tags) && m.tags.includes('rejected');
const poolFor = (it, media, hotels) => {
  media = media.filter(m => !isRejected(m));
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

// ═══════════════ Сет T2 (21.12.2026): фото не повторюються, підбірки не дублюють одна одну ═══════════════
// Дизайн: vault Agents/01_Content_Agent/Collections_No_Repeat_Set_T2_Design_2026-12-21.md. Перемикачі — тут, одним місцем:
//  REPEAT_DAYS        — опубліковане фото не беремо автоматично стільки днів (пости в роботі — завжди). Влад: «назавжди» → 3650
//  SAME_PLATFORM_ONLY — повтор рахуємо в межах платформи (TG і IG однієї пари можуть мати ті самі фото)
//  EMPTY_ITEM         — пункт підбірки без жодного перевіреного фото: 'drop' (прибрати, цифру перерахувати) | 'dark' (як до T2)
//  MIN_ITEMS          — якщо після прибирання лишилось менше — підбірку не робимо, Ірі «бракує фото …», черга назад
//  SAME_COLL_SHARE / SAME_COLL_DAYS — та сама підбірка (частка спільних пунктів від більшої) за стільки днів → нову не робимо
export const T2 = { REPEAT_DAYS: 90, LOOKBACK_DAYS: 180, SAME_PLATFORM_ONLY: true, EMPTY_ITEM: 'drop', MIN_ITEMS: 3, SAME_COLL_SHARE: 0.8, SAME_COLL_DAYS: 30 }
export const T2_ACTIVE = ['ready_for_review', 'changes_requested', 'approved', 'needs_data', 'regenerating', 'generating', 'planned']

// Пости, що можуть «зайняти» фото: у роботі + опубліковані за LOOKBACK_DAYS; версія вкладено (FK current_version_id) — один запит
export const usedPlansUrl = (sbExpr) => `={{ ${sbExpr} }}/rest/v1/content_plan?select=id,platform,slot_type,pillar,review_status,scheduled_for,published_at,story_id,`
  + `ver:post_versions!current_version_id(media_ids,render_params)&current_version_id=not.is.null`
  + `&or=(review_status.in.(${T2_ACTIVE.join(',')}),published_at.gte.{{ $now.minus({ days: ${T2.LOOKBACK_DAYS} }).toISODate() }})&limit=5000`

// Медіа зі всіма колонками: до SQL 031 колонок phash / dup_of нема — select=* не падає, ключ тоді = media_id
export const mediaAllUrl = (sbExpr) => `={{ ${sbExpr} }}/rest/v1/media?select=*&storage_path=not.is.null&or=(type.is.null,type.eq.photo)&limit=10000`

// Апка рахує відбитки нових фото (server/phash.ts). dry_run: стара апка (до деплою T2) не опублікує нічого через цей виклик
export const hashBody = `={{ JSON.stringify({ action: 'photo_hash', limit: 60, dry_run: true }) }}`

export const USED_JS = `const T2 = ${JSON.stringify(T2)};
const T2_ACTIVE = ${JSON.stringify(T2_ACTIVE)};
// «те саме фото»: однаковий кадр під різними media_id має спільний dup_of (SQL 031 + апка)
const photoKey = (m) => (m && (m.dup_of || m.media_id)) || null;
const keyOfId = (id, byId) => photoKey(byId[id] || { media_id: id });
// фото поста: звичайний — media_ids; підбірка — обкладинка + усі фото пунктів
const planPhotos = (p) => {
  const v = p && p.ver; if (!v) return [];
  const col = v.render_params && v.render_params.collection;
  if (col) return [col.cover && col.cover.media_id, ...((col.slides || []).flatMap(s => s.media_ids || []))].filter(Boolean);
  return (v.media_ids || []).filter(Boolean);
};
// ключі фото, які вже стоять в ІНШИХ постах: у роботі — будь-яка дата; опубліковані — останні REPEAT_DAYS
const usedKeys = (plans, byId, me) => {
  const cut = Date.now() - T2.REPEAT_DAYS * 86400000;
  const out = new Map();
  for (const p of plans || []) {
    if (!p || !p.id || p.id === me.plan_id) continue;
    if (T2.SAME_PLATFORM_ONLY && me.platform && p.platform && p.platform !== me.platform) continue;
    // у роботі — лише слоти не старші за вікно: забуті чернетки з жовтня не тримають фото вічно
    const live = T2_ACTIVE.includes(p.review_status) && (!p.scheduled_for || Date.parse(p.scheduled_for) >= cut);
    const pub = !!p.published_at && Date.parse(p.published_at) >= cut;
    if (!live && !pub) continue;
    for (const id of planPhotos(p)) { const k = keyOfId(id, byId); if (k && !out.has(k)) out.set(k, p); }
  }
  return out;
};
// унікальні за ключем, порядок зберігається; skip — ключі, які вже зайняті
const uniqByKey = (ids, byId, skip) => { const seen = new Set(skip || []); const out = []; for (const id of ids || []) { const k = keyOfId(id, byId); if (k && !seen.has(k)) { seen.add(k); out.push(id); } } return out; };`

// Підбірка ↔ інші підбірки: пункт = готель з бази (hotel_id) або назва без службових слів. Потрібні NAME_JS + POOL_JS (norm).
export const COLL_REPEAT_JS = `const itemSig = (name, hotelId, hotels) => {
  if (hotelId) return hotelId;
  const h = Object.values(hotels || {}).find(x => x && x.name && (nameIn(name, x.name) || nameIn(x.name, name)));
  return h ? h.hotel_id : nameTokens(name).join(' ');
};
// схожі підбірки: [{ plan, share, common: [назви], same: bool }] — найсхожіша перша
const similarCollections = (items, plans, hotels, me) => {
  const mine = items.map(it => ({ sig: itemSig(it.name, it.hotel_id, hotels), name: it.name }));
  const out = [];
  for (const p of plans || []) {
    if (!p || p.id === me.plan_id) continue;
    const col = p.ver && p.ver.render_params && p.ver.render_params.collection;
    if (!col || !Array.isArray(col.slides)) continue;
    const live = T2_ACTIVE.includes(p.review_status) && (!p.scheduled_for || Date.parse(p.scheduled_for) >= Date.now() - T2.REPEAT_DAYS * 86400000);
    if (!live && !p.published_at) continue;
    const theirs = new Set(col.slides.map(s => itemSig(s.name, null, hotels)));
    const common = mine.filter(x => x.sig && theirs.has(x.sig)).map(x => x.name);
    if (!common.length) continue;
    const share = common.length / Math.max(mine.length, theirs.size);
    const when = Date.parse(p.published_at || p.scheduled_for || '') || Date.now();
    const recent = Math.abs(Date.now() - when) <= T2.SAME_COLL_DAYS * 86400000 || live;
    out.push({ plan_id: p.id, title: (col.cover && col.cover.title) || 'підбірка', date: String(p.scheduled_for || '').slice(5, 10).split('-').reverse().join('.'),
      status: p.review_status, published: !!p.published_at, share, common, same: share >= T2.SAME_COLL_SHARE && recent });
  }
  return out.sort((a, b) => b.share - a.share);
};`
