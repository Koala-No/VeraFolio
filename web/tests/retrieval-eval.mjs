import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import aliases from '../src/packs/11408/search.ts'
import { review } from './retrieval-cases.ts'
import { groups } from './retrieval-100.mjs'
import { modelSearches } from './retrieval-models.mjs'

const { questions, retrieval, stores } = JSON.parse(readFileSync(0, 'utf8'))
const documents = [...review.map(([text], i) => ({ id: 'L' + (i + 1), text })), ...questions]
const ids = new Set(documents.map(doc => doc.id))
const cases = Object.entries(groups).flatMap(([group, rows]) =>
  rows.map(([query, ...targets]) => ({ group, query, targets })))

assert.equal(ids.size, 170)
assert.deepEqual(Object.values(groups).map(group => group.length), [20, 30, 20, 20, 10])
assert.equal(new Set(cases.map(item => item.query)).size, 100)
for (const { group, targets } of cases) {
  assert.equal(targets.length, group === '库外' ? 0 : group === '跨概念' ? 2 : 1)
  assert.equal(new Set(targets).size, targets.length)
  assert(targets.every(id => ids.has(id)))
}

// Link the two hash-checked modules without browser storage or remote providers.
const linked = 'const externalEmbedding = () => null\n' +
  (stores + '\n' + retrieval).replace(/^import .*$/gm, '') + '\nexport { lexicalHash }'
const legacy = await import('data:text/javascript;base64,' +
  Buffer.from(stripTypeScriptTypes(linked)).toString('base64'))
const space = {
  id: 'eval', session: {}, documents: [{ id: '408', name: '408', excluded_pages: [] }],
  units: documents.map(({ text }, i) => ({
    id: documents[i].id, document_id: '408', text, page: i + 1, label: '', figure_hashes: [],
  })),
}
await legacy.indexDocument(null, space, {})
const store = new legacy.LocalSqliteVecAdapter()
const points = space.units.map(unit => unit.point)

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().trim()
}

function terms(text, pack) {
  const tokens = []
  const content = text.replace(/为什么|怎么|什么|如何|是否|哪些|[的了吗呢]/g, ' ')
  for (const [word] of content.matchAll(/[a-z\d]+|\p{Script=Han}+/gu)) {
    if (/^[a-z\d]/.test(word)) tokens.push(word)
    else for (let i = 1; i < word.length; i++) tokens.push(word.slice(i - 1, i + 1))
  }
  if (pack) aliases.forEach((rule, i) => {
    if (rule.test(text)) tokens.push('@' + i)
  })
  return tokens
}

function descending(a, b) {
  return b.score - a.score || a.index - b.index
}

function bm25(docs, pack = false) {
  const df = new Map()
  const rows = docs.map(({ text }, index) => {
    const body = normalize(text)
    const tokens = terms(body, pack)
    const tf = new Map()
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
    for (const token of tf.keys()) df.set(token, (df.get(token) ?? 0) + 1)
    return { index, body, tf, length: tokens.length }
  })
  const average = rows.reduce((sum, row) => sum + row.length, 0) / rows.length
  return input => {
    const query = normalize(input)
    const words = new Set(terms(query, pack))
    const hits = []
    for (const { index, body, tf, length } of rows) {
      const exact = Number(body.includes(query))
      let score = 5 * exact
      let matches = 0
      for (const word of words) {
        const count = tf.get(word)
        if (!count) continue
        matches++
        const idf = Math.log((rows.length + 1) / (df.get(word) + .5))
        score += idf * count * 2.2 / (count + 1.2 * (.25 + .75 * length / average))
      }
      if (score) hits.push({ index, score, exact, coverage: matches / Math.max(1, words.size) })
    }
    return hits.sort(descending)
  }
}

const lexical = bm25(documents)
const expanded = bm25(documents, true)

async function localVectors(query) {
  const scores = await store.search(points, legacy.lexicalHash(query))
  return points.map(({ id }, index) => ({ index, score: scores.get(id) ?? 0 }))
    .filter(hit => hit.score > 0).sort(descending)
}

function fuse(...lists) {
  const scores = new Map()
  for (const list of lists) list.slice(0, 20).forEach(({ index }, rank) => {
    scores.set(index, (scores.get(index) ?? 0) + 1 / (60 + rank + 1))
  })
  return Array.from(scores, ([index, score]) => ({ index, score })).sort(descending)
}

async function rerank(query) {
  const words = expanded(query)
  const features = new Map(words.map(hit => [hit.index, hit]))
  return fuse(words, await localVectors(query)).slice(0, 20).map(({ index, score }) => {
    const hit = features.get(index)
    const bonus = hit ? hit.exact + hit.coverage + hit.score / words[0].score : 0
    return { index, score: score * 61 + bonus }
  }).sort(descending)
}

function metrics(rows) {
  const positives = rows.filter(row => row.targets.length)
  const negatives = rows.filter(row => !row.targets.length)
  const latency = rows.map(row => row.ms).sort((a, b) => a - b)
  const percentile = p => +latency[Math.ceil(p * rows.length) - 1].toFixed(2)
  const mean = (items, fn) => items.length ? +(items.reduce((n, row) => n + fn(row), 0) / items.length).toFixed(4) : null
  return {
    n: rows.length,
    hit1: mean(positives, row => row.rank === 1),
    hit5: mean(positives, row => row.rank > 0),
    recall5: mean(positives, row => row.targets.filter(id => row.hits.flat().includes(id)).length / row.targets.length),
    mrr5: mean(positives, row => row.rank ? 1 / row.rank : 0),
    empty: mean(rows, row => !row.hits.length),
    falsePositive: mean(negatives, row => row.hits.length > 0),
    p50: percentile(.5), p95: percentile(.95),
  }
}

async function evaluate(name, queries, search, corpus = documents) {
  const rows = []
  for (const item of queries) {
    const start = performance.now()
    const results = await search(item.query)
    const hits = results.slice(0, 5).map(hit => corpus[hit.index].ids ?? corpus[hit.index].id)
    const ms = performance.now() - start
    const rank = hits.findIndex(hit => item.targets.some(id => Array.isArray(hit) ? hit.includes(id) : hit === id)) + 1
    rows.push({ ...item, hits, rank, ms })
  }
  const summary = { all: metrics(rows) }
  for (const group of new Set(rows.map(row => row.group))) {
    summary[group] = metrics(rows.filter(row => row.group === group))
  }
  return { name, summary, rows }
}

async function chunkComparison() {
  const queries = cases.filter(item => item.targets.length && item.targets.every(id => !id.startsWith('L')))
  let markdown = ''
  const spans = questions.map(({ id, text }) => {
    markdown += '## ' + id + '\n'
    const start = markdown.length
    markdown += text + '\n\n'
    return { id, start, end: start + text.length }
  })
  const semantic = markdown.trim().split(/(?=^## )/m).map(text => ({
    id: text.split('\n')[0].slice(3), text: text.trim(),
  }))
  assert.deepEqual(semantic.map(doc => doc.text), questions.map(doc => '## ' + doc.id + '\n' + doc.text))
  const windows = []
  const complete = new Set()
  for (let start = 0; start < markdown.length; start += 150) {
    const end = start + 180
    const overlap = span => Math.min(span.end, end) - Math.max(span.start, start)
    // Several short stems can share a window. Credit each with at least half its body present.
    const ids = spans.filter(span => overlap(span) >= (span.end - span.start) / 2).map(span => span.id)
    for (const span of spans) {
      if (span.start >= start && span.end <= end) complete.add(span.id)
    }
    windows.push({ ids, text: markdown.slice(start, end) })
    if (end >= markdown.length) break
  }
  const results = []
  for (const [name, chunks, intact] of [['window', windows, complete.size], ['heading', semantic, semantic.length]]) {
    const result = await evaluate(name, queries, bm25(chunks), chunks)
    results.push({ ...result, chunks: chunks.length, intact, completeness: intact / questions.length })
  }
  return results
}

const runs = []
const searches = {
  'v0.3.1': async query => (await legacy.search(space, query.trim().toLowerCase(), {})).map(hit => ({ index: hit.page - 1 })),
  BM25: lexical,
  RRF: async query => fuse(lexical(query), await localVectors(query)),
  'RRF+11408+light': rerank,
}
for (const [name, search] of Object.entries(searches)) runs.push(await evaluate(name, cases, search))
const chunks = await chunkComparison()
const output = 'web/.vite/retrieval-100'
mkdirSync(output, { recursive: true })
function report() {
  writeFileSync(output + '/results.json', JSON.stringify({ runs, chunks }, null, 2))
}
report()
console.table(runs.map(run => ({ name: run.name, ...run.summary.all })))
console.table(chunks.map(({ name, summary: { all }, intact, completeness, chunks }) => ({
  name, n: all.n, hit1: all.hit1, mrr5: all.mrr5, intact, completeness, chunks,
})))
for await (const [name, search] of modelSearches(documents, expanded, localVectors, fuse)) {
  const result = await evaluate(name, cases, search)
  runs.push(result)
  report()
  console.table({ [name]: result.summary.all })
}
