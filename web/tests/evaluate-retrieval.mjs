import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import dictionary from '../src/packs/11408/search.ts'
import { cases, lectures } from './retrieval-benchmark.mjs'

const questions = JSON.parse(readFileSync(0, 'utf8'))
const corpus = [...lectures, ...questions]
const ids = new Set(corpus.map(doc => doc.id))
assert.equal(ids.size, 170)
assert.equal(new Set(cases.map(item => item.query)).size, 100)
assert.deepEqual(Object.fromEntries(Object.entries(Object.groupBy(cases, item => item.group))
  .map(([key, rows]) => [key, rows.length])), {
  literal: 20, spoken: 30, distinguish: 20, compound: 20, negative: 10,
})
for (const { query, targets, group } of cases) {
  assert(query.trim() && targets.every(id => ids.has(id)), query)
  assert.equal(new Set(targets).size, group === 'compound' ? 2 : Number(group !== 'negative'))
}

function normalize(vector) {
  const length = Math.sqrt(vector.reduce((sum, n) => sum + n*n, 0))
  return length ? vector.map(n => n / length) : vector
}

// daee97f retrieval.ts and vectorStores.ts, for plain pages without outline labels.
function lexicalHash(text) {
  const vector = Array(512).fill(0)
  for (const [word] of text.normalize('NFKC').toLowerCase().matchAll(/\p{Script=Han}|[\p{Script=Latin}\d]+|[+%−-]/gu)) {
    let hash = 2166136261
    for (const char of word) hash = Math.imul(hash ^ char.codePointAt(0), 16777619)
    vector[(hash >>> 0) % vector.length]++
  }
  return normalize(vector)
}

function cosine(a, b) {
  return a.reduce((sum, n, i) => sum + n * b[i], 0)
}

function tokenize(text) {
  const tokens = []
  const content = text.replace(/为什么|什么|怎么|如何|是否|哪些|[了的呢吗啊]/g, ' ')
  for (const [word] of content.matchAll(/[a-z\d]+|\p{Script=Han}+/gu)) {
    if (/^[a-z\d]/.test(word)) tokens.push(word)
    else {
      const chars = Array.from(word)
      for (let i = 1; i < chars.length; i++) tokens.push(chars[i-1] + chars[i])
    }
  }
  return tokens
}

function rank(items, score) {
  return items.map(doc => ({ doc, score: score(doc) })).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score).map(item => item.doc)
}

function fuse(lexical, vectors) {
  const scores = new Map()
  for (const list of [lexical, vectors]) {
    list.slice(0, 20).forEach((doc, i) => scores.set(doc, (scores.get(doc) ?? 0) + 1 / (61 + i)))
  }
  return rank([...scores.keys()], doc => scores.get(doc))
}

function index(pages) {
  const df = new Map()
  const docs = pages.map(({ id, text }) => {
    const body = text.normalize('NFKC').toLowerCase()
    const tokens = tokenize(body)
    const tf = new Map()
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
    for (const key of tf.keys()) df.set(key, (df.get(key) ?? 0) + 1)
    return { id, text, body, tf, length: tokens.length, vector: normalize(lexicalHash(text)) }
  })
  const avg = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length

  return async (input, method, provider) => {
    const raw = input.toLowerCase()
    if (method === 'v0.3.1') {
      const vector = lexicalHash(raw)
      return rank(docs, doc => {
        const similarity = cosine(doc.vector, vector)
        return Number(doc.text.toLowerCase().includes(raw)) + (similarity > 0.35 ? similarity : 0)
      })
    }
    const query = raw.normalize('NFKC')
    const words = [...new Set(tokenize(query))]
    const rules = method === '11408' ? dictionary.filter(rule => rule.test(query)) : []
    const related = doc => rules.filter(rule => rule.test(doc.body)).length
    const lexical = rank(docs, doc => {
      let score = 5 * Number(doc.body.includes(query)) + related(doc)
      for (const word of words) {
        const tf = doc.tf.get(word)
        if (!tf) continue
        const count = df.get(word)
        const idf = Math.log1p((docs.length - count + 0.5) / (count + 0.5))
        score += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * doc.length / avg))
      }
      return score
    })
    if (method === 'BM25') return lexical
    const vector = provider ? await provider.query(input) : lexicalHash(query)
    const vectors = rank(docs, doc => {
      const similarity = cosine(provider ? provider.vectors.get(doc.id) : doc.vector, vector)
      return similarity > 0.35 ? similarity : 0
    })
    const fused = fuse(lexical, vectors)
    if (provider && fused.length) return provider.rerank(input, fused.slice(0, 20))
    if (method !== '11408') return fused
    return rank(fused.slice(0, 20), doc => {
      const coverage = words.filter(word => doc.tf.has(word)).length / Math.max(1, words.length)
      return 1 / (1 + fused.indexOf(doc)) + coverage + related(doc) + 2 * Number(doc.body.includes(query))
    })
  }
}

function settings(kind, baseURL, model) {
  const env = key => process.env['VERAFOLIO_' + kind + '_' + key] || process.env[kind + '_' + key]
  return { key: env('API_KEY'), url: env('BASE_URL') || baseURL, model: env('MODEL') || model }
}

async function request(config, route, payload) {
  const url = new URL(config.url.replace(/\/$/, '') + '/' + route)
  assert(url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname))
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: config.model, ...payload }),
  })
  if (!response.ok) throw new Error(route + ' HTTP ' + response.status)
  return response.json()
}

async function remote(embedding, reranker) {
  let dimension
  async function embed(input) {
    const { data } = await request(embedding, 'embeddings', { input })
    assert.equal(data.length, input.length)
    return data.sort((a, b) => a.index - b.index).map((row, i) => {
      assert.equal(row.index, i)
      dimension ??= row.embedding.length
      assert(dimension && row.embedding.length === dimension && row.embedding.every(Number.isFinite))
      assert(row.embedding.some(value => value !== 0))
      return normalize(row.embedding)
    })
  }
  const vectors = new Map()
  for (let i = 0; i < corpus.length; i += 32) {
    const batch = corpus.slice(i, i + 32)
    const values = await embed(batch.map(doc => doc.text))
    batch.forEach((doc, j) => vectors.set(doc.id, values[j]))
  }
  return {
    vectors,
    query: async input => (await embed([input]))[0],
    async rerank(query, candidates) {
      const top = Math.min(5, candidates.length)
      const { results } = await request(reranker, 'rerank', {
        query, documents: candidates.map(doc => doc.text), top_n: top,
      })
      assert.equal(results.length, top)
      assert.equal(new Set(results.map(row => row.index)).size, top)
      return results.map(({ index }) => {
        assert(Number.isInteger(index) && candidates[index])
        return candidates[index]
      })
    },
  }
}

function recall(row) {
  if (!row.questionIds) return row.targets.filter(id => row.hits.includes(id)).length / row.targets.length
  const recovered = new Set(row.hits.flatMap(id => questionsByWindow.get(id)))
  return row.questionIds.filter(id => recovered.has(id)).length / row.questionIds.length
}

function summarize(rows) {
  const positive = rows.filter(row => row.targets.length)
  const negative = rows.filter(row => !row.targets.length)
  const mean = fn => positive.length ? positive.reduce((sum, row) => sum + fn(row), 0) / positive.length : null
  const times = rows.map(row => row.ms).sort((a, b) => a - b)
  return {
    n: rows.length, hit1: mean(row => row.rank === 1), hit5: mean(row => row.rank > 0),
    recall5: mean(recall),
    mrr5: mean(row => row.rank ? 1 / row.rank : 0),
    empty: rows.filter(row => !row.hits.length).length / rows.length,
    falsePositive: negative.length ? negative.filter(row => row.hits.length).length / negative.length : null,
    p50: times[Math.ceil(times.length * .5) - 1], p95: times[Math.ceil(times.length * .95) - 1],
  }
}

const metrics = {}
async function run(name, search, queries, method, provider) {
  const rows = []
  for (const item of queries) {
    const start = performance.now()
    const hits = (await search(item.query, method, provider)).slice(0, 5).map(doc => doc.id)
    const ms = performance.now() - start
    const rank = hits.findIndex(id => item.targets.includes(id)) + 1
    rows.push({ ...item, hits, rank, ms })
  }
  writeFileSync(name + '.json', JSON.stringify(rows, null, 2))
  metrics[name] = { all: summarize(rows) }
  for (const [group, subset] of Object.entries(Object.groupBy(rows, row => row.group))) {
    metrics[name][group] = summarize(subset)
  }
}

const search = index(corpus)
for (const name of ['v0.3.1', 'BM25', 'RRF', '11408']) await run(name, search, cases, name)

// Split the same ordered stream of Markdown sections after removing heading markup.
// A stem belongs to a window if its midpoint is inside. Keep chunk ranks, including overlaps.
const examCases = cases.filter(row => row.targets.length && row.targets.every(id => !id.startsWith('L')))
const stream = questions.map(doc => doc.text).join('\n\n')
let offset = 0
const spans = questions.map(({ id, text }) => {
  const start = offset
  const end = start + text.length
  offset = end + 2
  return { id, start, end, middle: Math.floor((start + end) / 2) }
})
const windows = []
for (let start = 0; start < stream.length; start += 120) {
  const end = Math.min(start + 160, stream.length)
  windows.push({ id: 'W' + windows.length, text: stream.slice(start, end), start, end })
  if (end === stream.length) break
}
writeFileSync('spans.json', JSON.stringify({ spans, windows }, null, 2))
const questionsByWindow = new Map(windows.map(win => [
  win.id, spans.filter(({ middle }) => win.start <= middle && middle < win.end).map(span => span.id),
]))
const windowQueries = examCases.map(({ targets, ...item }) => ({
  ...item, questionIds: targets,
  targets: windows.filter(win => questionsByWindow.get(win.id).some(id => targets.includes(id))).map(win => win.id),
}))
assert(windowQueries.every(row => row.targets.length > 0))
await run('window', index(windows), windowQueries, 'BM25')
await run('section', index(questions), examCases, 'BM25')
metrics.window.complete = spans.filter(span =>
  windows.some(win => win.start <= span.start && win.end >= span.end)).length
metrics.section.complete = questions.length
function report() {
  writeFileSync('metrics.json', JSON.stringify(metrics, null, 2))
  console.table(Object.fromEntries(Object.entries(metrics).map(([name, result]) => [name, result.all])))
  console.log('Complete stems:', metrics.window.complete, metrics.section.complete)
}
report()
const embedding = settings('EMBEDDING', 'https://api.openai.com/v1', 'text-embedding-3-small')
const reranker = settings('RERANK', 'https://api.jina.ai/v1', 'jina-reranker-v2-base-multilingual')
if (embedding.key && reranker.key) {
  await run('dense', search, cases, 'dense', await remote(embedding, reranker))
  metrics.dense.models = [embedding.model, reranker.model]
  report()
} else {
  console.log('Dense group skipped: need both EMBEDDING_API_KEY and RERANK_API_KEY.')
}
