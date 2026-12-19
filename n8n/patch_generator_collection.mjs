// Сет K (19.12.2026): форма «collection» (пост-підбірка) у Post Generator VZk3w2jPwXFexId2.
// Правимо ЛИШЕ дві ноди: «Code - Build Prompt» і «Code - Lint Post» — точковими вставками в ЖИВИЙ код (не build_generator.js:
// той перезапише live Finalize, WF-043.md). Усі вставки спрацьовують тільки при input.form === 'collection', інші форми як були.
//   node n8n/patch_generator_collection.mjs dry               → показати, що зміниться (нічого не пише)
//   node n8n/patch_generator_collection.mjs test-create       → копія «[TEST] Post Generator · Сет K» з патчем (неактивна)
//   node n8n/patch_generator_collection.mjs test-update <id>  → оновити копію з живого генератора + патч
//   node n8n/patch_generator_collection.mjs prod              → бекап у n8n/src/ + патч живого генератора
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const GEN_ID = 'VZk3w2jPwXFexId2'
const MARK = 'Сет K (19.12): підбірка'

const mcp = JSON.parse(readFileSync(join(here, '..', '..', '..', '.mcp.json'), 'utf8'))
const env = (mcp.mcpServers || mcp)['n8n-mcp'].env
const base = env.N8N_API_URL.replace(/\/$/, '')
const api = base.endsWith('/api/v1') ? base : base + '/api/v1'
const headers = { 'X-N8N-API-KEY': env.N8N_API_KEY, 'Content-Type': 'application/json' }
const call = async (method, path, body) => {
  const r = await fetch(api + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const t = await r.text()
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${t.slice(0, 400)}`)
  return JSON.parse(t)
}

// Точкова заміна: рядок має бути в коді рівно один раз, інакше стоп (живий код розійшовся з очікуваним)
function sub(code, from, to, label) {
  const n = code.split(from).length - 1
  if (n !== 1) throw new Error(`патч «${label}»: очікував 1 входження, знайшов ${n}`)
  return code.replace(from, to)
}

function patchBuild(code) {
  if (code.includes(MARK)) return code
  code = sub(code, "  const story = input.story || null;\n",
    "  const story = input.story || null;\n" +
    "  // " + MARK + " — input.collection {theme, ask, items[{name, place, country, hotel, words, visited}]} (лише form 'collection')\n" +
    "  const coll = input.form === 'collection' && input.collection && Array.isArray(input.collection.items) && input.collection.items.length >= 2 ? input.collection : null;\n",
    'coll')
  code = sub(code, "    story: 'ІСТОРІЯ.",
    "    collection: 'ПІДБІРКА. Спільна тема (це key_idea) + короткий блок на КОЖЕН пункт у тому порядку, як дала Іра. Перший рядок — гачок про тему підбірки. Далі на кожен пункт окремий абзац, що починається з назви пункту точно як у даних («Назва — …»): одна конкретна деталь саме цього пункту з даних + кому він підійде — 1–2 КОРОТКІ речення (до ~220 знаків на пункт), без переліку всіх фактів і нюансів: обери головне. Пункт, про який у даних лише назва й місце, — одне коротке речення без вигаданих особливостей (можна «що б я уточнила»). Наприкінці одне речення-висновок або мʼяке питання до читача. Без рейтингу, без нумерації, без markdown-зірочок (Instagram їх не показує). Назву пункту пиши рівно як у даних, без країни після неї. Не підставляй назви послуг і брендів, яких немає в даних (Kids Club, spa, butler тощо — лише якщо вони там є).',\n    story: 'ІСТОРІЯ.",
    'FORMS.collection')
  code = sub(code, "  if (form === 'story' && !story) form = platform === 'telegram' ? 'observation' : form;\n",
    "  if (form === 'story' && !story) form = platform === 'telegram' ? 'observation' : form;\n" +
    "  if (form === 'collection' && !coll) form = 'observation';\n",
    'form guard')
  code = sub(code, "  const experienceConfirmed = !!storyText || visited;\n",
    "  const experienceConfirmed = !!storyText || visited || !!(coll && coll.items.some(x => x && (x.words || x.visited)));\n",
    'experience')
  code = sub(code, "  const LIM = { telegram:",
    "  const LIM = coll ? '300–1400' : { telegram:",
    'LIM')
  code = sub(code, "  if (!tour && !hotel && !storyText) parts.push(clientQ",
    "  if (coll) {\n" +
    "    const cl = (s, n) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);\n" +
    "    const head = 'ПІДБІРКА ІРИ (тема: «' + cl(coll.theme, 160) + '»' + (coll.ask ? '; її побажання до формату: «' + cl(coll.ask, 600) + '»' : '') + '). Пункти по порядку — на кожен рівно один абзац, назва точно як тут:';\n" +
    "    const rows = coll.items.map((x, i) => {\n" +
    "      const h = x.hotel || null;\n" +
    "      const d = [(i + 1) + ') ' + cl(x.name, 120) + (x.place ? ' (напрямок, не готель)' : '')];\n" +
    "      if (x.country) d.push('   Країна (службове, у текст не додавай після назви): ' + cl(x.country, 60));\n" +
    "      if (x.words) d.push('   Слова Іри про цей пункт (підтверджено): «' + cl(x.words, 600) + '»');\n" +
    "      if (h && h.key_detail) d.push('   Ключова деталь: ' + cl(h.key_detail, 500));\n" +
    "      if (h && h.who_for) d.push('   Кому підходить: ' + cl(h.who_for, 400));\n" +
    "      if (h && h.caveat) d.push('   Нюанс: ' + cl(h.caveat, 300));\n" +
    "      if (h && h.ira_visited && h.ira_notes) d.push('   Іра була тут, її нотатки: ' + cl(h.ira_notes, 500));\n" +
    "      if (!x.words && !(h && h.key_detail)) d.push('   Даних про цей пункт немає, лише назва — одне коротке речення без вигаданих особливостей.');\n" +
    "      return d.join('\\n');\n" +
    "    });\n" +
    "    parts.push(head + '\\n' + rows.join('\\n'));\n" +
    "  }\n" +
    "  if (!coll && !tour && !hotel && !storyText) parts.push(clientQ",
    'coll data block')
  code = sub(code, "    _meta: { form, ctaAllowed,",
    "    _meta: { collection: coll ? coll.items.map(x => String(x.name || '').trim()).filter(Boolean) : null, form, ctaAllowed,",
    '_meta')
  return code
}

function patchLint(code) {
  if (code.includes(MARK)) return code
  code = sub(code, "  if (/(?<![\\p{L}])[А-ЯІЇЄҐA-Z]{8,}(?![\\p{L}])/u.test(text)) errors.push('Капс-спам');\n",
    "  // " + MARK + ": назви з даних капсом (ZANZIBAR EDIT) — не капс-спам\n" +
    "  const CAPS = (text.match(/(?<![\\p{L}])[А-ЯІЇЄҐA-Z]{8,}(?![\\p{L}])/gu) || []).filter(w => !String(inputBlob || '').includes(w));\n" +
    "  if (CAPS.length) errors.push('Капс-спам');\n",
    'caps')
  code = sub(code, "  const LEN = { telegram: [200, 1300],",
    "  if (meta.form === 'collection' && Array.isArray(meta.collection)) {\n" +
    "    const norm = (s) => String(s || '').toLowerCase().replace(/[’ʼ']/g, '').replace(/\\s+/g, ' ').trim();\n" +
    "    const tl = norm(text);\n" +
    "    for (const nm of meta.collection) {\n" +
    "      const n = norm(nm).replace(/^the\\s+/, '');\n" +
    "      const key = n.split(' ').filter(w => w.length >= 4)[0] || n;\n" +
    "      if (n && !tl.includes(n) && !tl.includes(key)) errors.push('Підбірка: пункт «' + nm + '» не згаданий — на кожен пункт окремий абзац з його назвою');\n" +
    "    }\n" +
    "    if (/\\*\\*/.test(text)) errors.push('Підбірка: без **жирного** — Instagram його не показує');\n" +
    "  }\n" +
    "  const LEN = meta.form === 'collection' ? [300, 1400] : { telegram: [200, 1300],",
    'collection lint')
  code = sub(code, "const blob = JSON.stringify({ slot: ctx._input.slot, tour: ctx._input.tour, hotel: ctx._input.hotel, story: ctx._input.story });",
    "const blob = JSON.stringify({ slot: ctx._input.slot, tour: ctx._input.tour, hotel: ctx._input.hotel, story: ctx._input.story, collection: ctx._input.collection || null });",
    'blob')
  return code
}

// Сет K, крок 2: «перепиши заново» підбірки з WF-046 — генератор отримує лише old_text (даних підбірки нема).
// Назви пунктів беремо з попереднього тексту (абзаци «Назва — …»), форма лишається collection, лінт перевіряє, що жоден не зник.
const MARK2 = 'Сет K regen'
function patchRegen(code) {
  if (code.includes(MARK2)) return code
  code = sub(code, "  const coll = input.form === 'collection' && input.collection",
    "  // " + MARK2 + ": переписати підбірку без input.collection (WF-046) — пункти з попереднього тексту\n" +
    "  const collRegen = input.form !== 'collection' && input.mode === 'regenerate' && slot.pillar === 'collection' && String(input.old_text || '').trim()\n" +
    "    ? String(input.old_text).split(/\\n\\s*\\n/).slice(1).map(p => (p.trim().match(/^([^—\\n]{2,60}?)\\s+—\\s/) || [])[1]).filter(Boolean).slice(0, 9) : [];\n" +
    "  const coll = input.form === 'collection' && input.collection",
    'collRegen')
  code = sub(code, "  if (form === 'collection' && !coll) form = 'observation';\n",
    "  if (form === 'collection' && !coll) form = 'observation';\n  if (!coll && collRegen.length >= 2) form = 'collection';\n", 'regen form')
  code = sub(code, "  const LIM = coll ? '300–1400' :", "  const LIM = (coll || collRegen.length >= 2) ? '300–1400' :", 'regen LIM')
  code = sub(code, "  if (!coll && !tour && !hotel && !storyText) parts.push(clientQ",
    "  if (!coll && collRegen.length >= 2) parts.push('ЦЕ ПІДБІРКА — переписуєш попередній текст (нижче). Збережи ВСІ пункти в тому ж порядку, по абзацу на кожен, назва на початку рівно так: ' + collRegen.join(', ') + '. Факти бери лише з попереднього тексту, нових не додавай.');\n" +
    "  if (!coll && !(collRegen.length >= 2) && !tour && !hotel && !storyText) parts.push(clientQ", 'regen block')
  code = sub(code, "    _meta: { collection: coll ? coll.items.map(x => String(x.name || '').trim()).filter(Boolean) : null,",
    "    _meta: { collection: coll ? coll.items.map(x => String(x.name || '').trim()).filter(Boolean) : (collRegen.length >= 2 ? collRegen : null),", 'regen meta')
  return code
}
function patchRegenLint(code) {
  if (code.includes(MARK2)) return code
  return sub(code, "story: ctx._input.story, collection: ctx._input.collection || null });",
    "story: ctx._input.story, collection: ctx._input.collection || null,\n  // " + MARK2 + ": числа й слова з попереднього тексту підбірки — теж дані\n  regen_from: (ctx._meta.collection && !ctx._input.collection) ? ctx._input.old_text || null : null });", 'regen blob')
}

const mode = process.argv[2] || 'dry'
const live = await call('GET', `/workflows/${GEN_ID}`)
const patched = JSON.parse(JSON.stringify(live))
for (const n of patched.nodes) {
  if (n.name === 'Code - Build Prompt') n.parameters.jsCode = patchRegen(patchBuild(n.parameters.jsCode))
  if (n.name === 'Code - Lint Post') n.parameters.jsCode = patchRegenLint(patchLint(n.parameters.jsCode))
}
const changed = patched.nodes.filter((n, i) => JSON.stringify(n) !== JSON.stringify(live.nodes[i])).map((n) => n.name)
console.log('змінено ноди:', changed.join(', ') || '—')
const body = (wf, name) => ({ name, nodes: wf.nodes, connections: wf.connections, settings: { executionOrder: wf.settings?.executionOrder || 'v1' } })

if (mode === 'dry' || mode === 'local') {
  // перевірка синтаксису патченого коду
  for (const n of patched.nodes.filter((x) => x.type === 'n8n-nodes-base.code')) new Function('$input', '$', '$json', 'DateTime', n.parameters.jsCode)
  console.log('синтаксис ок')
  if (mode === 'local') {
    // local [input.json] [answer.json]: промпт і лінт на прикладі, без OpenAI і без n8n
    const bc = patched.nodes.find((n) => n.name === 'Code - Build Prompt').parameters.jsCode
    const lc = patched.nodes.find((n) => n.name === 'Code - Lint Post').parameters.jsCode
    const input = JSON.parse(readFileSync(process.argv[3], 'utf8'))
    const out = new Function('$input', 'DateTime', bc.replace('return [{ json: buildPrompt(inp) }];', 'return buildPrompt(inp);'))({ first: () => ({ json: input }) }, null)
    console.log('meta', JSON.stringify(out._meta))
    console.log('--- user prompt ---\n' + out.userPrompt)
    if (process.argv[4]) {
      const ans = readFileSync(process.argv[4], 'utf8')
      const lint = new Function('$json', '$', lc.replace(/const decision = [\s\S]*$/, 'return res;'))
      const res = lint({ output: [{ content: [{ text: ans }] }] }, () => ({ last: () => ({ json: { ...out, _input: input } }) }))
      console.log('--- lint ---', JSON.stringify({ errors: res.errors, warnings: res.warnings }, null, 1))
    }
  }
} else if (mode === 'test-create' || mode === 'test-update') {
  const name = '[TEST] ' + live.name + ' · Сет K'
  const r = mode === 'test-create' ? await call('POST', '/workflows', body(patched, name)) : await call('PUT', `/workflows/${process.argv[3]}`, body(patched, name))
  console.log('тестова копія', r.id, r.name)
} else if (mode === 'prod') {
  if (!changed.length) { console.log('уже з патчем — нічого не роблю'); process.exit(0) }
  // перший бекап (до сету K) не перезаписуємо; наступні прогони — з міткою часу
  const bk = join(here, 'src', 'generator_live_before_setk_2026-12-19.json')
  writeFileSync(existsSync(bk) ? bk.replace('.json', '_' + Date.now() + '.json') : bk, JSON.stringify(live, null, 2))
  // лише дві ноди: решта (Finalize, OpenAI, IF) — рівно як у живому
  const r = await call('PUT', `/workflows/${GEN_ID}`, body(patched, live.name))
  console.log('прод оновлено', r.id, r.name, 'active=' + r.active)
}
