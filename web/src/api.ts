import { server, tokenForServer } from './storage'
import { toolArgGuard } from './askUser'
import { diagnostic, fileLabel } from './filePrivacy'


export type Space = { id: string; subject: string; chapter: string }
export type SpaceOverview = {
  id: string
  due: number
  kind: 'space' | 'mastery' | 'practice' | 'reading'
  progress?: number
  position?: number
  total?: number
  pending: boolean
  updated?: number
  sources: { id:string; name:string; count:number; page?:number }[]
}
export type SourceDocument = {
  folder?: string
  media?: import('./media').Track
  id: string
  name: string
  page_count: number
  chapter: string
  topics: string[]
  excluded_pages: number[]
  scan_pages: number[]
  unit_labels: string[]
  figure_hashes: string[][]
  figure_count: number
  indexed_chunks: number
}
export const stages = ['reading', 'parsing', 'extracting', 'chunking', 'indexing'] as const
export type IngestionStage = typeof stages[number]
export type Citation = {
  citation_id?: number
  page_image?: string
  label?: string
  figure_hashes?: string[]
  document_id?: string
  document: string
  page: number
  page_text: string
  passage: string
}
export type TutorBudget = { window: number; system: number; memory: number; materials: number; messages: number }
export type AskUserQuestion = { id: string; prompt: string; options: string[]; multi_select: boolean; allow_free_text: boolean }
export type AskUser = { call_id: string; questions: AskUserQuestion[] }
export type TutorHistory = { role: 'assistant' | 'user'; content: string }
export type TutorPreview = {
  budget: TutorBudget
  history: TutorHistory[]
  backups: { provider: string; model: string }[]
  playbook: string
  manifest: import('./retrieval').WorkspaceManifest
  token: string
  provider: string
  model: string
  passages: Citation[]
  granted: boolean
}
export type ConventionConflict = {
  tail: Citation
  next_slot: Citation
  active: 'tail' | 'next_slot' | null
}
export type Card = {
  diagram_type?: 'circular_queue'
  topic: string
  topics?: string[]
  title: string
  body: string
  formula: string
  comparison?: string[][]
  citation?: Citation
}
export type Question = { previous_attempts?: number; verification_status?: Attempt["verification_status"]; corrected?: boolean; hints_used?: number; id: string; prompt: string; options: string[] }
export function choiceKeys(options: string[]) {
  return options.length === 2 ? '√×' : 'ABCD'
}
export type DraftSubmission = { batch_token: string; sheet: string; revision: number }
export type QueueDiagram = { path: number[]; rear: number; captions: string[]; notes: string[] }
export type Attempt = {
  variant: boolean
  verification_status: 'curated' | 'user_confirmed' | 'rule_verified' | 'unverified'
  batch_token: string
  round_token: string | null
  question_id: string
  topic: string
  choice: string | null
  confidence: 'confident' | 'uncertain' | 'unknown' | 'self_skipped' | 'unanswered'
  correct: boolean | null
  hints_used: number
  solution_viewed: boolean
}
type Feedback = Grade & {
  explanation: string
  citation: Citation
  diagram_type: 'circular_queue' | 'reserved_slot' | null
}
export type VariantOrigin = { provenance: 'curated' | 'ai_generated' | 'imported'; sample: boolean }
export type PracticeCard = Question & VariantOrigin & {
  verification_status: Attempt['verification_status']
  topic: string
  round_token: string
  batch_token: string
  sheet: string
  hints: string[]
  attempt: Attempt | null
  feedback: (Omit<Feedback, 'citation'> & { citation: Citation | null }) | null
}
export type Grade = {
  answer: string
  correct: boolean | null
  disputed: boolean
  corrections: string[]
}
export type BatchResult = {
  doubts: Record<string, string[]>
  attempts: Attempt[]
  missing_topics: string[]
  deleted_source_topics: string[]
  retests: (VariantOrigin & { prompt: string; options: string[]; attempt: Attempt; feedback: Feedback | null })[]
  feedback: (Feedback | null)[]
  previous: { attempt: Attempt; feedback: Grade | null; prompt: string; options: string[] }[]
  conflict: ConventionConflict | null
  summary: {
    counts: Record<string, number>
    mastery: Record<string, string>
    queue: string[]
    skipped: string[]
    mistakes: Record<string, string>
    evidence: Record<string, Attempt[]>
    retest: {
      total: number
      paired: number
      passed: number
      not_started: number
      assisted: number
      missing: number
      failed: number
      abandoned: number
    }
  }
  diagram: QueueDiagram | null
}
export type QuizScope = { chapters: string[]; topics: string[]; count: number; output_language: 'zh-CN' | 'en-US' }
export type Action =
  | { generate_quiz: QuizScope }
  | { coverage: Workbench['coverage'] }
  | { batch_token: string; question_id: string; doubt: string }
  | { batch_token: string; question_id: string; confirm_aid: true; scratchpad?: true }
  | { batch_token: string; question_id: string; disputed: boolean; corrected_answer?: string }
  | { active_convention: 'tail' | 'next_slot' }
  | { position: number }
  | { confirm_walkthrough: true }
  | { study_mode: Workbench['study_mode'] }
  | { quiz_document: string }
  | { restart_batch: string; latest?: boolean }
  | { practice: string; round_token: string }
  | { practice_token: string; hint: number }
  | { practice_token: string; response: string }
  | { practice_token: string; selection: string }
  | { practice_token: string; reveal: true }
  | { pause_practice: string }
  | { start_sprint: SprintRequest; confirmed_plan: SprintOverlay }
  | { end_sprint: true }
export type SprintItem = { topic: string; minutes: number; reason: string }
export type SprintRequest = {
  minutes: number | null
  brief?: boolean
  focus?: string
  important?: string[]
  estimates?: Record<string, number>
}
export type SprintOverlay = {
  page_keys: string[] | null
  brief: boolean
  minutes: number | null
  covered: SprintItem[]
  deferred: SprintItem[]
  review_minutes: number
}
export type Workbench = Space & {
  domain: import("./packs/domain").Domain
  material_space: boolean
  reading_only: boolean
  outbound_consent: boolean
  tutor_available: boolean
  quiz_pending: boolean
  paused_quiz: { batch_token: string; pages: Record<string, [string, number]> } | null
  doubts: Record<string, string[]>
  assistance: Record<string, { answer: string; explanation: string }>
  conflict: ConventionConflict | null
  study_mode: 'learn_then_test' | 'direct_test' | 'practice_one_by_one'
  coverage: Record<string, string[]>
  available_chapters: string[]
  quiz_topics: Record<string, string[]>
  position: number
  cards: Card[]
  diagram: QueueDiagram | null
  questions: Question[]
  draft: DraftSubmission | null
  result: BatchResult | null
  personal_history: BatchResult['retests']
  personal_summary: BatchResult['summary'] | null
  practice: PracticeCard | null
  recommendations: SprintItem[]
  pending_retests: string[]
  candidate_topics: string[]
  sprint: SprintOverlay | null
  sprint_started_at: string | null
  sprint_done: string[]
}

export class AccessDenied extends Error {}
export class EmbeddingApproval extends Error {
  readonly preview: { space_id: string; provider: string; model: string; passages: string[]; revision?:string }
  constructor(preview: EmbeddingApproval['preview']) {
    super('请核对向量服务和待发送的内容。')
    this.preview = preview
  }
}

function validPreview(preview: EmbeddingApproval['preview'], path: string) {
  return typeof preview?.space_id === 'string' && path.startsWith('/spaces/' + preview.space_id + '/') &&
    typeof preview.provider === 'string' && preview.provider.trim() !== '' &&
    typeof preview.model === 'string' && preview.model.trim() !== '' &&
    Array.isArray(preview.passages) && preview.passages.every(line => typeof line === 'string')
}

async function send(path: string, init: RequestInit, address = server, token = tokenForServer()) {
  const headers = new Headers(init.headers)
  if (token) headers.set('Authorization', 'Bearer ' + token)
  const response = await fetch(address + '/api' + path, {
    ...init,
    headers,
    redirect: 'error',
    cache: 'no-store',
  })
  if (response.status === 401) throw new AccessDenied('访问令牌无效，请检查 VERAFOLIO_ACCESS_TOKEN。')
  if (!response.ok) {
    if (response.status >= 500 && path.endsWith('/draft')) throw new Error('服务暂时不可用，请稍后重试。')
    const { detail, preview } = (await response.json().catch(() => null)) ?? {}
    if (response.status === 403 && validPreview(preview, path))
      throw new EmbeddingApproval(preview)
    if (typeof detail === 'string') throw new Error(diagnostic(detail))
    throw new Error(response.status === 422 ? '请检查填写内容。' : '无法打开学习空间，请检查连接后重试。')
  }
  return response
}

export async function checkServer(address: string, token: string) {
  const response = await send('/health', { signal: AbortSignal.timeout(8000) }, address, token)
  if ((await response.json())?.status !== 'ok') throw new Error()
}

function spaces(path: string, method: string, body?: object, signal?: AbortSignal) {
  return send('/spaces' + path, {
    method,
    signal,
    headers: body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    body: body instanceof FormData ? body : JSON.stringify(body),
  })
}

export async function request<T>(path: string, method = 'GET', body?: object, signal?: AbortSignal): Promise<T> {
  if (!server) return (await import('./localVault')).localRequest<T>(path, method, body)
  const response = await spaces(path, method, body, signal)
  if (path.endsWith('/deck.apkg') || path.endsWith('/recording') || path.endsWith('/podcast/audio')) return new Uint8Array(await response.arrayBuffer()) as T
  if (response.status === 204) return undefined as T
  return response.json()
}

async function* events(response: Response) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader()
  const interrupted = new Error('模型服务中断，请重试。')
  if (!reader || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) throw interrupted
  let pending = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      const frames = (pending + value).split(/\r?\n\r?\n/)
      pending = frames.pop()!
      for (const frame of frames) {
        const event = /^event: *(.+)$/m.exec(frame)?.[1]
        if (!event) continue
        const data = JSON.parse(/^data: *(.+)$/m.exec(frame)?.[1] ?? 'null')
        yield { event, data }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export async function importDocument(
  space: string, file: File, stage: (name: IngestionStage) => Promise<void>,
  embedding_consent?: EmbeddingApproval['preview'],
): Promise<SourceDocument> {
  const path = '/' + space + '/documents/stream'
  if (!server) return request(path, 'POST', { file, stage, embedding_consent })
  const form = new FormData()
  form.append('file', file, fileLabel(file.name))
  if (embedding_consent) form.append('embedding_consent', JSON.stringify(embedding_consent))
  const response = await spaces(path, 'POST', form)
  for await (const { event, data } of events(response)) {
    if (event === 'stage' && stages.includes(data)) await stage(data)
    else if (event === 'ready' && data?.id) return data
    else if (event === 'approval' && validPreview(data, '/spaces' + path))
      throw new EmbeddingApproval(data)
    else if (event === 'failed' && typeof data === 'string') throw new Error(diagnostic(data))
    else break
  }
  throw new Error('导入连接中断，请检查资料列表。')
}

export async function readStep(path: string, signal: AbortSignal) {
  if (!server) return (await import('./localVault')).localRequest<string>(path, 'GET')
  const response = await spaces(path, 'GET', undefined, signal)
  for await (const { event, data } of events(response)) {
    if (event === 'step' && typeof data === 'string') return data
  }
  throw new Error('未收到讲解。')
}

export async function tutorStream(
  space: string,
  token: string,
  signal: AbortSignal,
  progress: (text: string) => void,
  answer: (text: string) => void,
  onAsk?: (card: AskUser, draft: boolean) => void,
  backups: number[] = [],
  onModel?: (model: string) => void,
  images: string[] = [],
): Promise<{ kind: 'answer' | 'variant'; citations: Citation[]; context?: string }> {
  const path = '/' + space + '/tutor/stream'
  if (!server) {
    const { localRequest } = await import('./localVault')
    const { reply, citations } = await localRequest<{ reply: () => Promise<string>; citations: Citation[] }>(
      path, 'POST', { token, confirm: true, signal, backups, progress, answer, onAsk, onModel, images },
    )
    return { kind: 'answer', citations, context: await reply() }
  }
  const response = await spaces(path, 'POST', { token, confirm: true, backups, ...(images.length && { images }) }, signal)
  const english: Record<string, string> = {
    '正在生成，请稍候…': 'Generating…',
    '推理已耗尽输出额度，正在重试…': 'Reasoning used all output tokens. Retrying…',
    '推理已耗尽输出额度，未生成正文。': 'Reasoning used all output tokens. No answer was generated.',
    '正文已截断，正在用同一模型续写…': 'Continuing with the same model…',
    '模型服务中断，请重试。': 'Connection interrupted. Retry.',
    '授权或资料已变化，生成已停止。': 'Consent or materials changed. Generation stopped.',
  }
  for await (const { event, data } of events(response)) {
    if (event === 'done' && ['answer', 'variant'].includes(data?.kind) && Array.isArray(data.citations))
      return data
    if (event === 'model' && typeof data?.model === 'string') {
      onModel?.(data.model)
      continue
    }
    if (event === 'ask_user' || event === 'ask_user_draft') {
      const draft = event === 'ask_user_draft'
      if (!onAsk || typeof data?.call_id !== 'string' || !data.call_id.trim() || data.call_id.length > 200) break
      const questions = draft && Array.isArray(data.questions) && !data.questions.length
        ? [] : toolArgGuard({ questions: data.questions })
      if (!questions) break
      onAsk({ call_id: data.call_id, questions }, draft)
      continue
    }
    if (typeof data?.text !== 'string') break
    const text = document.documentElement.lang === 'en-US' && Object.hasOwn(english, data.text) ? english[data.text] : data.text
    if (event === 'error') throw new Error(diagnostic(text))
    if (event === 'progress') progress(diagnostic(text))
    if (event === 'delta') answer(data.text)
  }
  throw new Error('模型服务中断，请重试。')
}
