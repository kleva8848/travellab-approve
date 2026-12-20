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
