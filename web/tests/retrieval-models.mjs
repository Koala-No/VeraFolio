import assert from 'node:assert/strict'

function provider(kind, route, defaultModel) {
  const prefix = 'VERAFOLIO_' + kind
  const evalKey = process.env['VERAFOLIO_EVAL_' + kind + '_API_KEY']
  const key = evalKey || process.env[prefix + '_API_KEY']
  if (!key) return
  const base = process.env[prefix + '_BASE_URL'] || (evalKey && 'https://api.siliconflow.cn/v1')
  assert(base, 'Set ' + prefix + '_BASE_URL for the configured provider')
  const url = new URL(base.replace(/\/+$/, '') + '/' + route)
  assert(url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  const model = process.env[prefix + '_MODEL'] || defaultModel
  return {
    model,
    async request(payload) {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, ...payload }),
      })
      if (!response.ok) throw new Error(kind + ' HTTP ' + response.status)
      return response.json()
    },
  }
}

async function denseIndex(provider, docs) {
  let dimension
  async function embed(input) {
    const { data } = await provider.request({ input })
    assert.equal(data.length, input.length)
    return data.sort((a, b) => a.index - b.index).map(({ index, embedding }, i) => {
      assert.equal(index, i)
      assert(Array.isArray(embedding) && embedding.every(Number.isFinite))
      dimension ??= embedding.length
      assert.equal(embedding.length, dimension)
      const norm = Math.hypot(...embedding)
      assert(norm > 0 && Number.isFinite(norm))
      return embedding.map(value => value / norm)
    })
  }

  const vectors = []
  for (let i = 0; i < docs.length; i += 16) {
    vectors.push(...await embed(docs.slice(i, i + 16).map(doc => doc.text)))
  }
  return async query => {
    const [vector] = await embed([query])
    return vectors.map((values, index) => ({
      index, score: values.reduce((sum, value, i) => sum + value * vector[i], 0),
    })).sort((a, b) => b.score - a.score)
  }
}

export async function* modelSearches(docs, expanded, localVectors, fuse) {
  const embedding = provider('EMBEDDING', 'embeddings', 'BAAI/bge-m3')
  const encoder = provider('RERANK', 'rerank', 'BAAI/bge-reranker-v2-m3')
  const vectors = embedding ? await denseIndex(embedding, docs) : localVectors
  const name = embedding ? 'Dense ' + embedding.model : 'local'
  if (embedding) yield [name, vectors]
  if (!encoder) return

  yield ['RRF+11408+' + name + '+Cross Encoder ' + encoder.model, async query => {
    const candidates = fuse(expanded(query), await vectors(query)).slice(0, 20)
    if (!candidates.length) return []
    const { results } = await encoder.request({
      query, documents: candidates.map(hit => docs[hit.index].text),
      top_n: candidates.length, return_documents: false,
    })
    assert.equal(results.length, candidates.length)
    assert.equal(new Set(results.map(hit => hit.index)).size, candidates.length)
    return results.map(({ index, relevance_score }) => {
      assert(Number.isInteger(index) && candidates[index] && Number.isFinite(relevance_score))
      return { index: candidates[index].index, score: relevance_score }
    }).sort((a, b) => b.score - a.score)
  }]
}
