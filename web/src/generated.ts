import type { Card, Citation, QuizScope } from './api'
import type { LocalQuestion } from './convention'
import { questionIdentity } from './ledger'
import type { Workspace } from './localVault'
import { isQuestionFile, markdownBody } from './markdown'
import { exercises } from './packs/exercises'
import { digest, fingerprint, sourceSpans } from './study'

export async function practiceQuestions(citation: Citation, topic: string, pack: string): Promise<LocalQuestion[]> {
  return exercises(citation, pack, await fingerprint(citation))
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
    for (const { role, text } of sourceSpans(markdownBody(citation.page_text))) {
      if (role !== 'text') continue
      const line = text.trim().replace(/[。.]$/, '')
      if (ids.length === count) return ids
      const topic = matches[ids.length % matches.length]
      const arithmetic = /^(\d{1,8}\s*[-+*]\s*\d{1,8})\s*=\s*(-?\d{1,16})$/.exec(line)
      if (!arithmetic) continue
      const [left, operator, right] = arithmetic[1].split(/\s*([-+*])\s*/)
      const a = BigInt(left), b = BigInt(right)
      const result = operator === '+' ? a + b : operator === '-' ? a - b : a * b
      if (result !== BigInt(arithmetic[2])) continue
      const identity = [citation.document_id, citation.page, line]
      const key = await digest(['arithmetic', ...identity, version, topic, scope.output_language])
      const id = 'generated-' + key
      if (ids.includes(id)) continue
      ids.push(id)
      if (space.questions.some(q => q.id === id)) continue
      // Preserve arithmetic option order even when the source revision changes.
      const order = await digest([...identity, topic, scope.output_language])
      const seed = parseInt(order.slice(0, 2), 16)
      const prompt = arithmetic[1] + ' = ?'
      const answer = 'ABCD'[seed % 4]
      const options = [0,1,2,3].map(i => String(result + BigInt(i - seed % 4)))
      space.questions.push({ id, topic, prompt, options, answer, verification_status: 'unverified',
        explanation: line, citation: { ...citation, passage: line } })
    }
  }
  if (ids.length !== count) throw new Error('范围内只有 ' + ids.length + ' 道题，请减少题数或扩大范围。')
  return ids
}
