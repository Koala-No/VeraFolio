import type { Card, Citation, QuizScope } from './api'
import type { LocalQuestion } from './convention'
import { questionIdentity } from './ledger'
import type { Workspace } from './localVault'
import { isQuestionFile, markdownBody } from './markdown'
import { exercises } from './packs/exercises'
import { digest, fingerprint, recallPassage, sourceSpans } from './study'

const number = /(?<![a-zA-Z0-9_.])[-+]?\d+(?:,\d{3})*(?:\.\d+)?/

function* quizLines(body: string) {
  const other: string[] = []
  for (const { role, text } of sourceSpans(body)) {
    if (role !== 'text') continue
    const line = text.replace(/[。！？!?.]+$/, '').trim()
    if (!recallPassage(line)) continue
    if (line.includes('=')) {
      for (const prior of other) yield { line: prior, quantity: null }
      other.length = 0
      yield { line, quantity: null }
      continue
    }
    const quantity = /[$`]|\\[\[(]/.test(line) ? null : number.exec(line)
    if (quantity && /\p{L}/u.test(line)) yield { line, quantity }
    else other.push(line)
  }
  for (const line of other) yield { line, quantity: null }
}

const opposites = [
  ['增加','减少'], ['大于','小于'], ['高于','低于'], ['上升','下降'], ['最小','最大'], ['至少','至多'],
  ['正比','反比'], ['相同','不同'], ['允许','禁止'], ['上限','下限'], ['输入','输出'],
  ['first','last'], ['increase','decrease'], ['higher','lower'], ['minimum','maximum'],
]

// Keep the same claim when a passage moves to another page or a quiz is reordered.
async function useDistractor(line: string) {
  return parseInt((await digest(line)).slice(-1), 16) % 2 === 1
}

function recall(line: string, quantity: RegExpExecArray | null, distract: boolean, english: boolean) {
  let blank: string, term: string, alternative: string | undefined
  if (quantity) {
    term = quantity[0]
    const end = quantity.index + term.length
    const clause = line.slice(end).split(/[，；;]|,(?!\d)/, 1)[0]
    blank = line.slice(0, quantity.index) + '____' + clause
    const rest = line.slice(end + clause.length)
    alternative = Array.from(rest.matchAll(new RegExp(number, 'g')), m => m[0]).find(n => n !== term)
    if (!alternative) alternative = term.replace(/\d(?=\D*$)/, d => String((Number(d)+1)%10))
  } else {
    const pair = opposites.find(words => words.some(word => line.includes(word)))
    if (pair) {
      term = pair.find(word => line.includes(word))!
      alternative = pair.find(word => word !== term)
      blank = line.replace(term, '____')
    } else {
      const phrase = /(?:是指|称为|等于|指向|表示|嵌入|是|为|公式|[：:，；/])\s*(\S.{1,47})$/u.exec(line)
      term = phrase ? phrase[1] : recallPassage(line)!.last
      blank = line.slice(0, -term.length) + '____'
    }
  }
  const proposal = distract && alternative ? alternative : term
  if (distract && !alternative) return {
    prompt: english ? `Does filling “${blank}” with “${term}” contradict the source?`
      : `「${blank}」填入「${term}」与原文不符吗？`, answer: '×',
  }
  const prompt = english ? `According to the source, does “${proposal}” fill the blank in “${blank}”?`
    : `按原文，「${blank}」的空格应填「${proposal}」吗？`
  return { prompt, answer: proposal === term ? '√' : '×' }
}

export async function practiceQuestions(citation: Citation, topic: string, pack: string): Promise<LocalQuestion[]> {
  const version = await fingerprint(citation)
  const applied = exercises(citation, pack, version)
  if (applied.length) return applied
  const excerpt = recallPassage(markdownBody(citation.page_text))
  if (!excerpt) return []
  const first = quizLines(excerpt.passage).next().value
  if (!first) return []
  const { prompt, answer } = recall(first.line, first.quantity, await useDistractor(first.line), false)
  return [{ id: [citation.document_id, version, citation.page, 'recall'].join(':'), variant: false, topic,
    prompt: topic + ' · ' + prompt, answer, options: ['√', '×'], verification_status: 'unverified',
    citation: { ...citation, passage: excerpt.passage }, explanation: excerpt.passage }]
}

export function distinctQuestions(questions: LocalQuestion[], attempts: Workspace['attempts'] = []) {
  const seen = new Set(attempts.map(a => questionIdentity(a.question_id)))
  return questions.filter(q => {
    const id = questionIdentity(q.id)
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export async function generateQuiz(space: Workspace, cards: Card[], scope: QuizScope, questions: LocalQuestion[]) {
  const { count, chapters, topics } = scope
  const active = Object.values(space.session.coverage).flat()
  if (!Number.isInteger(count) || count < 1 || count > 30 || !chapters.length || !topics.length ||
    chapters.some(c => !active.includes(c)) || space.session.sprint) throw new Error('请核对章节范围与题数。')
  const documents = new Map(space.documents.filter(d => chapters.includes(d.chapter)).map(d => [d.id, d]))
  const pages = cards.filter(c => documents.has(c.citation!.document_id!))
  const tags = (c: Card) => c.topics!.length ? c.topics! : [documents.get(c.citation!.document_id!)!.chapter]
  if (topics.some(t => !pages.some(c => tags(c).includes(t)))) throw new Error('请核对考点范围。')
  const source = (c: Citation) => c.document_id + ':' + c.page
  const activePages = new Map(pages.map(card => [source(card.citation!), tags(card)]))
  const candidates = questions.filter(q => {
    const page = activePages.get(source(q.citation))
    if (!page || q.variant) return false
    const exercise = q.id.startsWith('exercise-') || q.id.endsWith(':bank')
    if (!exercise && q.verification_status !== 'user_confirmed') return false
    return page.includes(q.topic) ? topics.includes(q.topic) : exercise && page.some(t => topics.includes(t))
  })
  const ids = distinctQuestions(candidates).slice(0, count).map(q => q.id)
  for (const card of pages) {
    if (ids.length === count) return ids
    const matches = tags(card).filter(t => topics.includes(t))
    if (!matches.length) continue
    const citation = card.citation!
    const version = await fingerprint(citation)
    if (isQuestionFile(citation.page_text)) continue
    for (const { line, quantity } of quizLines(markdownBody(citation.page_text))) {
      if (ids.length === count) return ids
      const topic = matches[ids.length % matches.length]
      const arithmetic = /^(\d{1,8}\s*[-+*]\s*\d{1,8})\s*=\s*(-?\d{1,16})$/.exec(line)
      const identity = [citation.document_id, citation.page, line]
      const distract = !arithmetic && await useDistractor(line)
      const key = await digest([arithmetic ? 'arithmetic' : 'recall-2-' + distract, ...identity, version, topic, scope.output_language])
      const id = 'generated-' + key
      if (ids.includes(id)) continue
      ids.push(id)
      if (space.questions.some(q => q.id === id)) continue
      // Preserve arithmetic option order even when the source revision changes.
      const order = arithmetic ? await digest([...identity, topic, scope.output_language]) : key
      const seed = parseInt(order.slice(0, 2), 16)
      const { prompt, answer } = arithmetic ? { prompt: arithmetic[1] + ' = ?', answer: 'ABCD'[seed % 4] }
        : recall(line, quantity, distract, scope.output_language === 'en-US')
      const options = arithmetic ? [0,1,2,3].map(i => String(BigInt(arithmetic[2]) + BigInt(i - seed % 4))) : ['√', '×']
      space.questions.push({ id, topic, prompt, options, answer, verification_status: 'unverified',
        explanation: line, citation: { ...citation, passage: line } })
    }
  }
  if (ids.length !== count) throw new Error('范围内只有 ' + ids.length + ' 道题，请减少题数或扩大范围。')
  return ids
}
