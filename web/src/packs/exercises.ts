import type { Citation } from '../api'
import type { LocalQuestion } from '../convention'
import { markdownBody } from '../markdown'
import { sourceSpans } from '../study'

export type Problem = Pick<LocalQuestion, 'prompt' | 'options' | 'answer' | 'hints' | 'explanation'>
export type SampleChapter = {
  documentId: string; subject: string; chapter: string; label: readonly [string, string]
  area: string; download: string; warmups: Problem[]
  topics: { id: string; topic: string; cue: RegExp; lesson: string; questions: Problem[] }[]
}

const chapters = import.meta.glob<SampleChapter>('./*/exercises.ts', { eager: true, import: 'sample' })
export const samples = new Map(Object.entries(chapters).map(([file, sample]) => [file.split('/')[1], sample]))

export function packExercise(id: string, pack: string) {
  return samples.has(pack) && id.startsWith('exercise-' + pack + '-')
}

export function exercises(citation: Citation, pack: string, revision: string): LocalQuestion[] {
  const sample = samples.get(pack)
  if (!sample) return []
  const { document_id, page, page_text } = citation
  const prose = Array.from(sourceSpans(markdownBody(page_text))).filter(s => s.role === 'text')
  const questions: LocalQuestion[] = []
  for (const item of sample.topics) {
    const passage = document_id === sample.documentId
      ? sample.topics[page-1] === item ? item.lesson : undefined
      : prose.find(s => item.cue.test(s.text))?.text
    if (!passage) continue
    item.questions.forEach((problem, i) => questions.push({
      ...problem, id: ['exercise-' + pack + '-' + item.id + '-' + i, document_id, revision, page].join(':'),
      variant: i > 0, topic: item.topic, verification_status: 'rule_verified', citation: { ...citation, passage },
    }))
  }
  return questions
}
