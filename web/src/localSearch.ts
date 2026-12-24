import type { Citation } from './api'

const extensions = import.meta.glob<RegExp[]>('./packs/*/search.ts', { eager:true, import:'default' })
const language = [
  /后进先出|先进后出|(?:最后|最晚|最迟|后)(?:放|加|插|进|来|到).{0,8}先(?:取|拿|出|走|离|删)/,
  /先进先出|(?:最早|最先|先)(?:放|加|插|进|来|到).{0,8}先(?:取|拿|出|走|离|删)/,
  /相邻|邻接|邻居|邻近/, /按层|层层|逐层|一层一层|分层/, /回溯|折返|退回|退到/,
  /折半|一半|减半|对半/, /有序|排好序|已排序/, /淘汰|移除|换走|换出|剔除/,
]

function terms(text: string) {
  const words = new Set<string>()
  const content = text.replace(/请问|请解释|请说说|请帮我|为什么|什么|意思|怎么|如何|这个|这是|那个|是否|哪些|一下|能否|[了的呢吗啊]|前面提到|上面提到|\b(?:the|of|and|or|in|for|is|are|this|that|what|how|why|explain)\b/g, ' ')
  for (const [word] of content.matchAll(/[\p{Script=Latin}\d]+|\p{Script=Han}+/gu)) {
    if (/^[\p{Script=Latin}\d]/u.test(word)) words.add(word)
    else {
      const chars = Array.from(word)
      for (let i = 1; i < chars.length; i++) words.add(chars[i-1] + chars[i])
    }
  }
  return words
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().trim()
}

// Only caller-selected passages participate, including in document-frequency counts.
export function rankCitations(input: string, citations: Citation[], pack: string,
                              vectors = new Map<Citation,number>()): Citation[] {
  const query = normalize(input)
  if (!query) return []
  const words = [...terms(query)]
  const extension = extensions['./packs/' + pack + '/search.ts']
  const aliases = (extension ? language.concat(extension) : language).filter(rule => rule.test(query))
  const frequency = new Map<string,number>()
  const candidates = citations.map(citation => {
    const body = normalize(citation.passage)
    const title = citation.label ? normalize(citation.label.split(' · ').slice(1).join(' · ')) : ''
    const text = title ? title + '\n' + body : body
    const hits = words.filter(word => text.includes(word))
    for (const word of hits) frequency.set(word, (frequency.get(word) ?? 0) + 1)
    const exact = text.includes(query)
    const heading = title && (title.includes(query) || hits.some(term => title.includes(term)))
    const related = aliases.filter(rule => rule.test(text)).length
    const similarity = vectors.get(citation)
    const score = Number(exact)*5 + (heading ? 1 : 0) + Math.min(2,related)
      + (words.length && similarity !== undefined ? similarity : 0)
    return { citation, score, hits }
  })
  // Weight rare adjacent characters and identifiers above shared textbook vocabulary.
  const idf = (count:number) => Math.log1p((citations.length + 1) / count)
  const scale = Math.max(1, words.length) * idf(1)
  for (const item of candidates) {
    for (const word of item.hits) item.score += 2 * idf(frequency.get(word)!) / scale
  }
  return candidates.filter(hit => hit.score > 0).sort((a,b) => b.score - a.score)
    .slice(0,5).map(hit => hit.citation)
}
