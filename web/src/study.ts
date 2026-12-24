import { curriculum } from './curriculum.ts'
import { englishLesson } from './lessonText.ts'
import { codeFence, heading } from './markdown.ts'
import type { Card, Citation } from './api'

export type Insight = {
  summary: string
  steps: { label: string; detail: string; nodes: string[]; focus: number }[]
}

function shortText(value: unknown, max: number) {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0') && Array.from(value).length <= max
}

export function validInsight(value: unknown): value is Insight {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2 ||
      !('summary' in value) || !shortText(value.summary, 1200) || !('steps' in value)) return false
  const { steps } = value
  return Array.isArray(steps) && steps.length >= 2 && steps.length <= 8 &&
    steps.every(step => step && Object.keys(step).length === 4 && shortText(step.label, 48) &&
      shortText(step.detail, 500) && Array.isArray(step.nodes) && step.nodes.length >= 1 &&
      step.nodes.length <= 6 && step.nodes.every((node: unknown) => shortText(node, 32)) &&
      Number.isSafeInteger(step.focus) && step.focus >= 0 && step.focus < step.nodes.length)
}

type Unit = { document_id: string; unit_index: number; fingerprint: string }
export type Anchor = Unit & { quote: string; start: number; field: 'source' | 'body' | 'formula' }
type Turn = Anchor & { id: string; query: string; answer: string; model: boolean }
type Flashcard = Anchor & { id: string; front: string; back: string }
export type Thread = { turns: Turn[]; saved: boolean }
type SavedInsight = Unit & { id: string; topic_index: number; content: Insight }
type SummaryNote = Unit & { id: string; start: number; text: string }
export type Revision = { id: string; fingerprint: string; start: number; before: string; after: string }
export type SummaryEdit = { outline: Heading[] } | { id: string } | Revision
export type StudyRecords = { summary_notes: SummaryNote[]; insights: SavedInsight[]; threads: Turn[]; flashcards: Flashcard[]; summaries: Section[] }
export type SelectionPreview = {
  note?: string
  playbook: string
  provider: string; model: string; quote: string; query: string; output_language: 'zh-CN' | 'en-US'; token: string
}
export type SelectionRequest = {
  note?: string
  anchor: Anchor; query?: string; flashcard?: boolean; output_language: 'zh-CN' | 'en-US'
  topic_index?: number; preview?: boolean; consent?: SelectionPreview
}

export async function digest(value: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function fingerprint(citation: Citation) {
  return digest([citation.page_text, citation.label, citation.figure_hashes])
}

export type Heading = Unit & { title: string }
type Section = Heading & { id: string; position: number }
type Block = { kind: 'definition' | 'convention' | 'formula' | 'pitfall' | 'excerpt' | 'widget'; start: number; text: string; note?: string }
export type StudySummary = {
  outline: Heading[]
  sections: (Section & { stale: boolean; citation: Citation | null; blocks: Block[] })[]
}

function* proseSpans(line: string, offset: number) {
  if (heading.test(line)) {
    const text = line.trimStart()
    yield { role: 'heading', index: offset + line.length - text.length, text }
    return
  }
  for (const match of line.matchAll(/\S.*?(?:[。！？!?]|\.(?=\s)|$)/gu))
    yield { role: 'text', index: offset + match.index, text: match[0] }
}

export function* sourceSpans(body: string) {
  let fence = '', opening = 0, widget = false, hidden = ''
  for (const row of body.matchAll(/[^\r\n]+/g)) {
    const line = row[0]
    const next = hidden ? '' : codeFence(line, fence)
    if (fence) {
      if (!next && widget && /^```[ \t]*$/.test(line))
        yield { role: 'widget', index: opening, text: body.slice(opening, row.index + line.length) }
      fence = next
    } else if (next) {
      fence = next
      opening = row.index
      widget = /^```(?:verafolio|openmind)-\w+[ \t]*$/.test(line)
    } else {
      // Keep offsets in the original source, including prose on either side of a raw code block.
      let start = 0
      for (const tag of line.matchAll(/<(\/?)(style|script|svg|pre|code)(?=[\s/>]|$)[^<>]*>?/gi)) {
        const name = tag[2].toLowerCase()
        if (hidden) {
          if (!tag[1] || name !== hidden) continue
          hidden = ''
        } else {
          yield* proseSpans(line.slice(start, tag.index), row.index + start)
          if (!tag[1] && !tag[0].endsWith('/>')) hidden = name
        }
        start = tag.index + tag[0].length
      }
      if (!hidden) yield* proseSpans(line.slice(start), row.index + start)
    }
  }
}

const words = new Intl.Segmenter('zh-CN', { granularity: 'word' })

export function recallPassage(body: string) {
  let start = -1, end = 0
  for (const { role, index, text } of sourceSpans(body)) {
    if (role !== 'text') continue
    if (/<\/?[a-zA-Z][^>]*>|!\[|\]\(|`|\*\*/.test(text) || !/[\p{L}\p{N}]/u.test(text)) continue
    const marker = /^(?:[-*+>]|\d{1,9}[.)])[ \t]+/.exec(text)
    const from = marker ? index + marker[0].length : index
    if (start < 0) start = from
    else if (body.slice(end, from).trim()) break
    end = index + text.length
  }
  if (start < 0) return
  const passage = body.slice(start, end)
  const text = passage.replace(/[。！？.!?]+$/u, '').trimEnd()
  const terms = Array.from(words.segment(text)).filter(term => term.isWordLike)
  if (new Set(terms.map(t => t.segment.toLowerCase())).size < 2) return
  const clauses = text.split(/(?:[，。；！？!?;]|[.,]\s+|\r?\n)\s*/u)
  const closingWords = clauses.at(-1)!
  const split = Math.ceil(terms.length / 2)
  const last = clauses.length > 1 && closingWords.length >= 2 && closingWords.length <= 40
    ? closingWords : text.slice(terms[Math.max(split, terms.length - 3)].index)
  return { passage, text, last }
}

function blocks(body: string, notes: Map<number, string>, revision?: number) {
  const found = new Set<Block['kind']>()
  const lines: Block[] = []
  let title: Block | undefined
  const rules: [Block['kind'], RegExp][] = [
    ['pitfall', /注意|边界|不能|仅当|误区|例外|pitfall|except|must not|boundary/i],
    ['convention', /约定|规定|记作|指向|convention|denote|notation/i],
    ['formula', /公式|[=≠≤≥$∑∫]|\\[\[(]|formula/i],
    ['definition', /定义|是指|称为|definition|defined as|\bis\b/i],
  ]
  for (const { role, text, index } of sourceSpans(body)) {
    const kind = role === 'widget' ? 'widget' : role === 'heading' ? 'excerpt' :
      rules.find(([, pattern]) => pattern.test(text))?.[0] ?? 'excerpt'
    if (role !== 'heading' && found.has(kind)) continue
    const start = Array.from(body.slice(0, index)).length
    const block: Block = { kind, text, start }
    if (role === 'heading') {
      title ??= block
      if (!notes.has(start) && start !== revision) continue
    } else found.add(kind)
    if (notes.has(start) && kind !== 'widget') block.note = notes.get(start)
    lines.push(block)
  }
  if (!found.size && title && !lines.includes(title)) lines.push(title)
  return lines
}

function unitId({ document_id, unit_index }: Pick<Unit, 'document_id' | 'unit_index'>) {
  return document_id + ':' + unit_index
}

export function sectionTitle(document: string, label: string) {
  return Array.from(document + ' · ' + label).slice(0, 160).join('')
}

export async function studySummary(space: StudyRecords & { id: string }, cards: Card[],
  change?: SummaryEdit): Promise<StudySummary> {
  const sources = new Map<string, Citation>()
  for (const { citation } of cards) {
    if (citation) sources.set((citation.document_id ?? space.id) + ':' + citation.page, citation)
  }
  const outline = await Promise.all(Array.from(sources.values(), async source => ({
    document_id: source.document_id ?? space.id, unit_index: source.page, fingerprint: await fingerprint(source),
    title: sectionTitle(source.document, source.label ?? 'Page ' + source.page),
  })))
  const current = new Map(outline.map(item => [unitId(item), item]))
  function sectionBlocks(section: Section) {
    const notes = new Map(space.summary_notes.filter(n => sameUnit(n, section)).map(n => [n.start, n.text]))
    return blocks(sources.get(section.id)!.page_text, notes,
      change && 'before' in change && change.id === section.id ? change.start : undefined)
  }
  if (change && 'outline' in change) {
    if (!change.outline.length || new Set(change.outline.map(unitId)).size !== change.outline.length)
      throw new Error('请保留至少一个小节，且不要重复。')
    space.summaries = change.outline.map((item, position) => {
      const id = unitId(item)
      const active = current.get(id)
      if (!active || !sameUnit(item, active) || !item.title.trim() || item.title.length > 160)
        throw new Error('请重新核对资料大纲。')
      return { ...active, id, position, title: item.title.trim() }
    })
  } else if (change) {
    const saved = space.summaries.find(s => s.id === change.id)
    if (!saved) throw new Error('章节已移除。')
    const active = current.get(change.id)
    if ('before' in change) {
      const { start, before, after, fingerprint } = change
      if (!active || !sameUnit(active, saved) || active.fingerprint !== fingerprint || !shortText(after, 16000))
        throw new Error('请重新核对资料大纲。')
      const block = sectionBlocks(saved).find(b => b.start === start && b.kind !== 'widget')
      const id = saved.id + ':' + start
      if (!block || (block.note ?? block.text) !== before) throw new Error('段落已变化，请重新核对。')
      space.summary_notes = space.summary_notes.filter(n => n.id !== id)
      space.summary_notes.push({ id, document_id: active.document_id, unit_index: active.unit_index, fingerprint, start, text: after })
    } else if (active) saved.fingerprint = active.fingerprint
    else space.summaries = space.summaries.filter(s => s !== saved)
  }
  if (change) {
    const kept = new Map(space.summaries.map(item => [item.id, item.fingerprint]))
    space.summary_notes = space.summary_notes.filter(n => kept.get(unitId(n)) === n.fingerprint)
  }
  const sections = [...space.summaries].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)).map(row => {
    const active = current.get(row.id)
    const citation = active && sameUnit(active, row) ? sources.get(row.id)! : null
    const lines = citation ? sectionBlocks(row) : []
    return { ...row, stale: !citation, citation, blocks: lines }
  })
  return { outline, sections }
}

function sameUnit(a: Unit, b: Unit) {
  return a.document_id === b.document_id && a.unit_index === b.unit_index && a.fingerprint === b.fingerprint
}

export async function resolveSelection(id: string, cards: Card[], anchor: Anchor) {
  const { field, start, quote } = anchor
  if (!quote.trim() || !Number.isInteger(start) || start < 0) return
  for (const card of cards) {
    const source = card.citation!
    if ((source.document_id ?? id) !== anchor.document_id || source.page !== anchor.unit_index ||
      await fingerprint(source) !== anchor.fingerprint) continue
    const body = field === 'source' ? source.page_text : card[field]
    if (Array.from(body).slice(start).join('').startsWith(quote)) return { body, source, text: source.page_text }
    if (id === curriculum?.id && (!source.document_id || (field === 'body' && body !== source.page_text))) {
      const translated = englishLesson(body)
      if (Array.from(translated).slice(start).join('').startsWith(quote))
        return { body: translated, source, text: source.document_id ? source.page_text : englishLesson(source.page_text) }
    }
  }
}

export async function selection(space: StudyRecords & { id: string }, cards: Card[], change: SelectionRequest, reply?: string) {
  const { anchor, query, flashcard } = change
  const { quote, start, field } = anchor
  const selected = await resolveSelection(space.id, cards, anchor)
  if (!selected) throw new Error('原文已变化，请重新选择。')
  const { body, text } = selected
  if (change.topic_index !== undefined) {
    const { topic_index } = change
    if (!Number.isSafeInteger(topic_index) || topic_index < 0 || field !== 'source') throw new Error('无效的解析位置。')
    const id = unitId(anchor) + ':' + topic_index
    if (reply !== undefined) {
      const content: unknown = JSON.parse(reply)
      if (!validInsight(content)) throw new Error('图示格式无效，请重新生成。')
      const { document_id, unit_index, fingerprint } = anchor
      space.insights = space.insights.filter(item => item.id !== id)
      space.insights.push({ id, document_id, unit_index, fingerprint, topic_index, content })
      return { content }
    }
    const saved = space.insights.find(item => item.id === id && sameUnit(item, anchor))
    return { content: saved ? saved.content : null }
  }
  const matches = (row: Anchor) => sameUnit(anchor, row) && row.start === start && row.field === field && row.quote === quote
  if (reply) {
    space.threads.push({ ...anchor, id: crypto.randomUUID(), query: query!, answer: reply, model: true })
  } else if (query !== undefined && !change.preview && !change.consent) {
    if (!query.trim() || query.length > 500) throw new Error('请输入选段疑问。')
    const terms = new Set(query.toLowerCase().match(/[a-z0-9]+|\p{Script=Han}/gu))
    const lines = Array.from(text.matchAll(/\S.*?(?:[。！？!?]|\.(?=\s)|$)/gmu), match => ({
      line: match[0], score: Array.from(terms).filter(term => match[0].toLowerCase().includes(term)).length,
      distance: Math.abs(match.index - start),
    }))
    const answer = lines.sort((a, b) => b.score - a.score || a.distance - b.distance)[0].line
    space.threads.push({ ...anchor, id: crypto.randomUUID(), query, answer, model: false })
  }
  if (flashcard && !space.flashcards.some(matches)) {
    const chars = Array.from(body)
    const front = chars.slice(Math.max(0, start - 48), start).join('') + ' […] ' +
      chars.slice(start + Array.from(quote).length, start + Array.from(quote).length + 48).join('')
    space.flashcards.push({ ...anchor, id: await digest(anchor), front, back: quote })
  }
  return { turns: space.threads.filter(matches), saved: space.flashcards.some(matches) }
}
