// node n8n/build_collection_cell.mjs [dump | test-dump | create | update <id> | test-create | test-update <id>]
// Прод WF-072: PRH5O4xCJzP5QWKG (active, 22.12) · тест: IkRG4SMJJeElFOtS (вимкнений, кличе тест-копію WF-070 0UV2H7DGlTq4CL0u)
// Правки Іри 22.12 («де він не знайшов фото — прогалина, нічого не поставиш»; «інші зображення, не лише з першого разу, декілька генерацій»).
// «[TravelLab] Collection Cell Photos (webhook)» (WF-072): «Інша фотка» / «Знайти фото» в клітинці підбірки в апці, коли своїх фото Іри
// і знайдених раніше під цей пункт уже немає → апка (server/coll_edit.ts startSearch) кличе цей webhook → той самий агент пошуку WF-070
// (офіційний сайт готелю / Pixabay / Openverse, без людей і логотипів, exclude — джерела вже бачених фото) → POST /api/publish
// {action:'coll_found'} → апка ставить знайдене в ту клітинку новою версією. Апка не чекає (202 одразу), Іра бачить «Шукаю…» і результат за ~1 хв.
// Вхід webhook: { plan_id, search_id, job: { key, name, place, kind, country, city, website, siblings, need, exclude } } + X-TL-Secret.
// Агент фото — безкоштовний бонус Іри (у КП не закладаємо). Instagram не скрейпимо.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const mode = process.argv[2] || 'dump'
const isTest = mode.startsWith('test-')
const CFG = {
  supabase: { id: 'oj5JHcgmtpi0FPHx', name: 'Travel Lab Test' },
  webhookAuth: { id: 'mO62EQmnKHlk93GW', name: 'TravelLab Approve Webhook' },
  // WF-070 агент пошуку (build_collection.mjs): прод / тест-копія
  photosId: process.env.TL_COLLECTION_PHOTOS_ID || (isTest ? '0UV2H7DGlTq4CL0u' : 'iQJL9LRtJl7G8Xmw'),
}
let x = 0
const node = (name, type, typeVersion, parameters, extra = {}) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, type, typeVersion, position: [(x += 240), 0], parameters, ...extra })

const job = `// Що шукати: job від апки + адреса Supabase (WF-070 качає й кладе фото в Storage сам)
const s = {};
for (const r of $('Supabase - Get Settings').all()) if (r.json && r.json.key) s[r.json.key] = r.json.value;
const b = ($('Webhook').first().json || {}).body || {};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const j = b.job || {};
if (!UUID.test(String(b.plan_id || '')) || !UUID.test(String(b.search_id || '')) || !j.name) throw new Error('bad body: ' + JSON.stringify(b).slice(0, 300));
const arr = (v) => Array.isArray(v) ? v.filter(Boolean).map(String) : [];
return [{ json: {
  key: String(j.key || 'coll'), name: String(j.name).slice(0, 120), place: !!j.place, kind: ['hotel', 'place', 'theme'].includes(j.kind) ? j.kind : (j.place ? 'place' : 'hotel'),
  country: j.country || null, city: j.city || null, website: j.website || null, siblings: arr(j.siblings).slice(0, 10), exclude: arr(j.exclude).slice(0, 80),
  need: Math.max(1, Math.min(4, Number(j.need) || 1)), supabase_url: String(s.supabase_url || '').replace(/\\/$/, ''),
  plan_id: b.plan_id, search_id: b.search_id, mini_app_url: String(s.mini_app_url || '').replace(/\\/$/, ''),
} }];`

const result = `// Відповідь агента → апці. Агент упав / нічого не дав — апка покаже Ірі «не знайшов» і запропонує свої фото
const j = $('Code - Job').first().json;
const ex = $json || {};
const added = Array.isArray(ex.added) ? ex.added.map(String) : [];
const note = added.length ? '' : String(ex.note || (ex.error && (ex.error.message || ex.error)) || 'нічого не знайшов').slice(0, 300);
return [{ json: { url: j.mini_app_url + '/api/publish', body: { action: 'coll_found', plan_id: j.plan_id, search_id: j.search_id, added, note } } }];`

const nodes = [
  node('Webhook', 'n8n-nodes-base.webhook', 2, {
    httpMethod: 'POST', path: isTest ? 'travellab-collection-photos-test' : 'travellab-collection-photos', authentication: 'headerAuth', responseMode: 'onReceived', responseCode: 202, options: {},
  }, { webhookId: isTest ? '7c1d2e94-5a3b-4f60-9d21-tl-coll-cell-test' : '7c1d2e94-5a3b-4f60-9d21-tl-coll-cell', credentials: { httpHeaderAuth: CFG.webhookAuth } }),
  node('Supabase - Get Settings', 'n8n-nodes-base.supabase', 1, { operation: 'getAll', tableId: 'settings', returnAll: true }, { credentials: { supabaseApi: CFG.supabase }, executeOnce: true }),
  node('Code - Job', 'n8n-nodes-base.code', 2, { jsCode: job }),
  node('Execute - Find Photos', 'n8n-nodes-base.executeWorkflow', 1.2, {
    source: 'database', workflowId: { __rl: true, value: CFG.photosId, mode: 'id' }, mode: 'once', options: { waitForSubWorkflow: true },
  }, { onError: 'continueRegularOutput', alwaysOutputData: true }),
  node('Code - Result', 'n8n-nodes-base.code', 2, { jsCode: result }),
  node('HTTP - Back To App', 'n8n-nodes-base.httpRequest', 4.2, {
    method: 'POST', url: '={{ $json.url }}', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.body) }}',
    options: { timeout: 70000, response: { response: { fullResponse: true, neverError: true } } },
  }, { credentials: { httpHeaderAuth: CFG.webhookAuth }, onError: 'continueRegularOutput' }),
]
const names = nodes.map((n) => n.name)
const connections = Object.fromEntries(names.slice(0, -1).map((n, i) => [n, { main: [[{ node: names[i + 1], type: 'main', index: 0 }]] }]))
const wf = {
  name: isTest ? '[TravelLab] Collection Cell Photos (webhook) · TEST' : '[TravelLab] Collection Cell Photos (webhook) · агент фото в клітинку підбірки',
  nodes, connections, settings: { executionOrder: 'v1', timezone: 'Europe/Kyiv' },
}
writeFileSync(join(here, isTest ? 'collection_cell.test.json' : 'collection_cell.json'), JSON.stringify(wf, null, 2))

if (!['create', 'update', 'test-create', 'test-update'].includes(mode)) {
  // dump / test-dump / будь-що інше — лише файл, в n8n нічого не шлемо
  console.log('dumped', nodes.length, 'nodes →', isTest ? 'n8n/collection_cell.test.json' : 'n8n/collection_cell.json')
} else {
  const mcp = JSON.parse(readFileSync(join(here, '..', '..', '..', '.mcp.json'), 'utf8'))
  const env = (mcp.mcpServers || mcp)['n8n-mcp'].env
  const base = env.N8N_API_URL.replace(/\/$/, '')
  const api = base.endsWith('/api/v1') ? base : base + '/api/v1'
  const headers = { 'X-N8N-API-KEY': env.N8N_API_KEY, 'Content-Type': 'application/json' }
  const upd = mode.endsWith('update')
  const url = upd ? `${api}/workflows/${process.argv[3]}` : `${api}/workflows`
  const r = await fetch(url, { method: upd ? 'PUT' : 'POST', headers, body: JSON.stringify(wf) })
  const t = await r.text()
  let j = null
  try { j = JSON.parse(t) } catch {}
  console.log(r.status, j ? `${j.id} ${j.name} active=${j.active}` : t.slice(0, 500))
}
