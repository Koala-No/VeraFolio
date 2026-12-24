import type { Attempt, BatchResult, SprintItem, SprintOverlay, SprintRequest } from './api'

type Summary = BatchResult['summary']
type Item = {
  id: string
  topic: string
  options: string[]
  answer: string | null
  verification_status: Attempt['verification_status']
  variant?: boolean
  hints_used?: number
  solution_viewed?: boolean
}

export function parseAnswer(raw: string, keys: string): Pick<Attempt, 'choice' | 'confidence'> | null {
  const token = raw.trim().toUpperCase().replace(/[ＡＢＣＤ？]/g, c => 'ABCD?'['ＡＢＣＤ？'.indexOf(c)])
  if (!token || token === '稍后') return { choice: null, confidence: 'unanswered' }
  if (token === '?') return { choice: null, confidence: 'unknown' }
  if (token === '跳') return { choice: null, confidence: 'self_skipped' }
  const choice = token.replace(/\?$/, '')
  if (choice.length !== 1 || !keys.includes(choice)) return null
  return { choice, confidence: choice === token ? 'confident' : 'uncertain' }
}

export function submit({
  questions, sheet, batch_token, confirm_blanks = false, hints_used = 0, solution_viewed = false,
  round_token = null, suspended = [],
}: {
  questions: Item[]; sheet: string; batch_token: string; confirm_blanks?: boolean; hints_used?: number
  solution_viewed?: boolean; round_token?: string | null; suspended?: string[]
}, history: Attempt[]): Attempt[] {
  if (history.some(a => a.batch_token === batch_token)) return []
  const tokens = sheet.split(/\r\n|[,，\r\n]/)
  const answers = questions.map((q, i) => {
    const judgment = q.options.length === 2 && q.options[0] === '√' && q.options[1] === '×'
    const answer = parseAnswer(tokens[i] ?? '', judgment ? '√×' : 'ABCD')
    if (!answer) throw new Error('第 ' + (i + 1) + ' 项无法识别')
    return answer
  })
  if (tokens.length > questions.length) throw new Error('第 ' + (questions.length + 1) + ' 项超出题数')
  if (!confirm_blanks && !solution_viewed && answers.some(a => a.confidence === 'unanswered'))
    throw new Error('请补全答案或确认留空')
  return questions.map((q, i) => {
    const answer = answers[i]
    return {
      ...answer, batch_token, round_token, question_id: q.id, topic: q.topic,
      correct: answer.choice && q.answer !== null && q.verification_status !== 'unverified' &&
        !suspended.includes(q.topic) ? answer.choice === q.answer : null,
      verification_status: q.verification_status, variant: !!q.variant, hints_used: q.hints_used ?? hints_used,
      solution_viewed: solution_viewed || !!q.solution_viewed || q.verification_status === 'user_confirmed',
    }
  })
}

type ReplayOptions = {
  exposures?: Pick<Attempt, 'batch_token' | 'question_id'>[]
  disputed?: [string, string][]
  suspended?: string[]
  answer_keys?: [string, string, string | null][]
  missing?: string[]
  first_retests?: Record<string, string>
  paired_topics?: string[]
}

// The same exercise can be cited by several documents. Only the first exposure is independent.
export function questionIdentity(id: string) {
  return id.startsWith('exercise-') ? id.split(':', 1)[0] : id
}

export function reviewReason(a: Attempt, correct: boolean | null) {
  if (a.verification_status === 'unverified' || correct === null) return null
  if (!correct) return 'wrong'
  if (a.solution_viewed || a.hints_used) return 'assisted'
  return a.confidence === 'uncertain' ? 'uncertain' : null
}

export function replay(history: Attempt[], batch: string, {
  exposures = history, suspended = [], disputed = [], answer_keys = [], missing = [], first_retests = {}, paired_topics = [],
}: ReplayOptions = {}): Summary {
  const counts: Summary['counts'] = {}
  const mastery = new Map<string, string>()
  const evidence = new Map<string, Attempt[]>()
  const topics = new Set<string>()
  const skipped = new Set<string>()
  const mistakes = new Map<string, string>()
  // Hiding a source removes its grade, but cannot make an identical question new again.
  const first = new Map<string, string>()
  for (const {question_id, batch_token} of exposures) {
    const identity = questionIdentity(question_id)
    if (!first.has(identity)) first.set(identity, JSON.stringify([batch_token, question_id]))
  }
  const weak = new Map<string, Exclude<keyof Summary['retest'], 'total' | 'paired'>>()
  const contested = new Set(disputed.map(key => JSON.stringify(key)))
  const keys = new Map(answer_keys.map(([b, q, key]) => [JSON.stringify([b, q]), key]))
  for (const a of history) {
    const { topic, confidence } = a
    const key = JSON.stringify([a.batch_token, a.question_id])
    const unseen = first.get(questionIdentity(a.question_id)) === key
    const answer = keys.get(key)
    const current = a.batch_token === batch
    if (!mastery.has(topic)) mastery.set(topic, 'unverified')
    if (suspended.includes(topic)) {
      mastery.set(topic, 'conflict_suspended')
      continue
    }
    if (contested.has(key) || (answer === null && a.verification_status !== 'unverified')) {
      if (mastery.get(topic) === 'unverified') mastery.set(topic, 'conflict_suspended')
      continue
    }
    if (a.verification_status === 'unverified') {
      if (current) counts.unverified = (counts.unverified ?? 0) + 1
      continue
    }
    const correct = a.choice && answer !== undefined ? answer === a.choice : a.correct
    if (a.choice && correct === null) {
      mastery.set(topic, 'conflict_suspended')
      continue
    }
    if (a.choice && reviewReason(a, correct))
      mistakes.set(a.question_id, a.batch_token)
    if (current) {
      const outcome = correct === null ? confidence : correct ? 'right' : 'wrong'
      counts[outcome] = (counts[outcome] ?? 0) + 1
    }
    const inRound = current || a.round_token === batch
    if (inRound) topics.add(topic)
    const viewed = a.variant && a.solution_viewed && confidence === 'unanswered'
    const deferred = !viewed && (confidence === 'unanswered' || confidence === 'self_skipped')
    const unaided = confidence === 'confident' && !a.hints_used && !a.solution_viewed
    const independent = unseen && unaided
    const pending = weak.get(topic)
    if (a.variant && unseen && (a.round_token === null || a.round_token === batch) &&
      (!Object.hasOwn(first_retests, topic) || first_retests[topic] === batch) &&
      (pending === 'missing' || pending === 'not_started')) {
      weak.set(topic, deferred ? 'abandoned' : !(correct || viewed) ? 'failed' : independent ? 'passed' : 'assisted')
    }
    if (deferred) {
      if (inRound || (a.variant && a.round_token === null && pending)) skipped.add(topic)
      continue
    }
    if (correct && !unseen && unaided && evidence.has(topic)) continue
    if (!correct || !independent) {
      evidence.delete(topic)
      mastery.set(topic, correct || viewed ? 'needs_verification' : 'needs_remediation')
      if (current) weak.set(topic, missing.includes(topic) ? 'missing' : 'not_started')
    } else {
      const previous = evidence.get(topic)?.at(-1)
      const fact = { ...a, correct }
      evidence.set(topic, previous ? [previous, fact] : [fact])
      mastery.set(topic, previous && (previous.variant || a.variant) ? 'provisionally_mastered' : 'verified_once')
    }
  }
  const paired = new Set(paired_topics.filter(topic => weak.has(topic))).size
  const retest = { total: weak.size, paired, passed: 0, not_started: 0, assisted: 0, missing: 0, failed: 0, abandoned: 0 }
  for (const outcome of weak.values()) retest[outcome]++
  return {
    counts, mastery: Object.fromEntries(mastery), skipped: [...skipped], evidence: Object.fromEntries(evidence),
    queue: ['needs_remediation', 'needs_verification'].flatMap(state =>
      [...topics].filter(t => mastery.get(t) === state && !skipped.has(t))),
    retest, mistakes: Object.fromEntries(mistakes),
  }
}

type BriefSource = { topic: string; id: string }
export type BriefInput = {
  enabled: boolean
  mastery: Summary['mastery']
  attempts: (BriefSource & { correct: boolean | null })[]
  due: BriefSource[]
  drift: BriefSource[]
  related: [string, string][]
  practice: { topic: string; session: string; seconds: number } | null
}
export type ProactiveBrief = {
  kind: 'opening' | 'repeat' | 'stall' | 'synthesis'
  reasons: {
    reason: 'needs_remediation' | 'needs_verification' | 'due' | 'drift' | 'repeat' | 'stall' | 'mastered'
    topic: string
    ids: string[]
  }[]
}

export function proactiveBrief({
  enabled, mastery, attempts, due, drift, related, practice,
}: BriefInput): ProactiveBrief | null {
  if (!enabled) return null
  if (practice) {
    const { topic } = practice
    const recent = attempts.filter(a => a.topic === topic).slice(-2)
    if (recent.length === 2 && recent.every(a => a.correct === false))
      return { kind: 'repeat', reasons: [{ reason: 'repeat', topic, ids: recent.map(a => a.id) }] }
    if (practice.seconds >= 180)
      return { kind: 'stall', reasons: [{ reason: 'stall', topic, ids: [practice.session] }] }
    return null
  }
  const pair = related.find(([a, b]) => a !== b &&
    mastery[a] === 'provisionally_mastered' && mastery[b] === 'provisionally_mastered')
  if (pair) return {
    kind: 'synthesis',
    reasons: pair.map(topic => ({
      reason: 'mastered', topic,
      ids: attempts.filter(a => a.topic === topic && a.correct).slice(-2).map(a => a.id),
    })),
  }
  const latest = new Map(attempts.map(a => [a.topic, a.id]))
  const reasons: ProactiveBrief['reasons'] = []
  for (const topic of Object.keys(mastery).sort()) {
    const reason = mastery[topic]
    if (reason === 'needs_remediation' || reason === 'needs_verification') {
      const id = latest.get(topic)
      reasons.push({ reason, topic, ids: id === undefined ? [] : [id] })
    }
  }
  for (const { topic, id } of due) reasons.push({ reason: 'due', topic, ids: [id] })
  for (const { topic, id } of drift) reasons.push({ reason: 'drift', topic, ids: [id] })
  return reasons.length ? { kind: 'opening', reasons } : null
}

const reasons: Record<string, string> = {
  needs_remediation: '答错或不会，先核对关键一步', needs_verification: '待独立验证，换一道新题',
  unverified: '尚未验证', verified_once: '已独立通过一次',
  provisionally_mastered: '暂时掌握，巩固迁移', conflict_suspended: '暂停计分，需确认约定或异议',
}

export function planSprint(estimates: Record<string, number>, summary: Summary,
  { minutes, brief = false, important = [], focus }: SprintRequest, missing: string[] = []): SprintOverlay {
  const covered: SprintItem[] = []
  const deferred: SprintItem[] = []
  let left = minutes
  const state = (t: string) => Object.hasOwn(summary.mastery, t) ? summary.mastery[t] : 'unverified'
  const order = Object.keys(reasons)
  const topics = Object.keys(estimates).sort((a, b) =>
    Number(summary.skipped.includes(a)) - Number(summary.skipped.includes(b)) ||
    Number(b === focus) - Number(a === focus) ||
    Number(important.includes(b)) - Number(important.includes(a)) ||
    order.indexOf(state(a)) - order.indexOf(state(b)))
  for (const topic of topics) {
    const cost = estimates[topic]
    const reason = reasons[state(topic)]
    const skip = state(topic) === 'conflict_suspended' ? reason
      : summary.skipped.includes(topic) ? '本轮跳过'
      : missing.includes(topic) ? '待补题'
      : brief && covered.length ? '单卡暂缓'
      : left !== null && cost + (covered.length ? 2 : 0) > left ? '时间不足' : null
    if (skip) deferred.push({ topic, minutes: cost, reason: skip })
    else {
      const label = topic === focus ? '手动指定 · ' : important.includes(topic) ? '重要 · ' : ''
      covered.push({ topic, minutes: cost, reason: label + reason })
      if (left !== null) left -= cost
    }
  }
  return { covered, deferred, minutes, brief, page_keys: null, review_minutes: covered.length && left !== null && left >= 2 ? 2 : 0 }
}

type Caption = { page_text: string; figure_hashes: string[] }
export type VisualCard = Caption & { answer: string }

export function visualPractice(card: VisualCard, source: Caption, recognized: string | null) {
  const hashes = source.figure_hashes
  if (!card.answer.trim() || !source.page_text.includes(card.answer) || recognized === null ||
    card.page_text !== source.page_text || !hashes.length || hashes.length > 2 ||
    hashes.length !== card.figure_hashes.length || new Set(hashes).size !== hashes.length ||
    hashes.some((hash, i) => !/^[a-f0-9]{64}$/.test(hash) || hash !== card.figure_hashes[i])) return 'ungraded'
  const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  const text = compact(recognized)
  return /正确|答案|解析|解答|answer|solution|[✔✓☑√]/i.test(text + compact(source.page_text)) ||
    text.includes(compact(card.answer)) ? 'guided' : 'independent'
}
