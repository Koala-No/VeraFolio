import { validInsight } from './study.ts'
import { validPlan } from './planning.ts'
import { validTrack, type Track } from './media.ts'
import type { Workspace } from './localVault'

export type InkTarget = {document_id:string; unit_index:number; question_id:string | null}
export type Point = [x:number, y:number, pressure:number]
export type Stroke = InkTarget & {
  id:string; tool:'pen' | 'highlighter'; width:number; color:string; points:Point[]
}

export function validStroke(p: Record<string, unknown>): p is Stroke {
  return typeof p.id === 'string' && uuid.test(p.id) && typeof p.document_id === 'string' &&
    !!p.document_id && Number.isSafeInteger(p.unit_index) && Number(p.unit_index) > 0 &&
    (p.question_id === null || typeof p.question_id === 'string' && !!p.question_id) &&
    (p.tool === 'pen' || p.tool === 'highlighter') && typeof p.color === 'string' && /^#[\da-f]{6}$/i.test(p.color) &&
    typeof p.width === 'number' && p.width > 0 && p.width <= 40 && Array.isArray(p.points) && p.points.length > 0 &&
    p.points.every(pt => Array.isArray(pt) && pt.length === 3 && pt.every(n => Number.isFinite(n) && n >= 0 && n <= 1))
}

export const tables = ['documents', 'units', 'questions', 'attempts', 'disputes', 'strokes', 'threads', 'flashcards', 'summaries', 'summary_notes', 'insights', 'media_notes', 'drills', 'memory', 'planning'] as const
type Session = Workspace['session']
type Batch = NonNullable<Session['batch']>
type HLC = [number, number]
export type SyncEnvelope = {
  event_id: string; space_id: string; hlc: HLC; device_id: string
  entity_kind: typeof tables[number] | 'spaces' | 'session' | 'excluded_pages' | 'figures'
  entity_id: string; op: 'put' | 'delete'; payload: Record<string, unknown>; blob_hashes: string[]
}

export function start(coverage: Session['coverage']): Session {
  return { brief_muted:false, domain: { pack: '', preset: '', skills: [] }, coverage, position: 0, study_mode: 'learn_then_test', active: null, batch: null,
    practice: null, paused: [], sprint: null, sprint_started_at: null, sprint_done: [] }
}

export function tick(now: number, [time, counter]: HLC): HLC {
  return now > time ? [now, 0] : [time, counter + 1]
}

function canonical(event: SyncEnvelope) {
  return JSON.stringify(event, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key,value[key]])) : value)
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/
const hash = /^[\da-f]{64}$/
const entities = new Set([...tables,'spaces','session','excluded_pages','figures'])

function valid(e: SyncEnvelope) {
  const {payload:p,entity_kind:k,entity_id:id,blob_hashes:hashes} = e
  if (![e.event_id,e.space_id,e.device_id].every(v => uuid.test(v)) || !Array.isArray(e.hlc) ||
      e.hlc.length !== 2 || !e.hlc.every(n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER) ||
      !entities.has(k) || typeof id !== 'string' || !id || !p || typeof p !== 'object' || Array.isArray(p) ||
      !Array.isArray(hashes) || !hashes.every(h => hash.test(h))) return false
  if (k === 'session' && !Object.hasOwn(start({}),id)) return false
  if (k === 'spaces' && id !== e.space_id) return false
  if (e.op === 'delete' && k === 'memory' && id !== '*') return false
  if (e.op === 'delete') return !Object.keys(p).length && !hashes.length
  if (e.op !== 'put') return false
  switch (k) {
    case 'spaces': return typeof p.subject === 'string' && typeof p.chapter === 'string'
    case 'session': return id === 'brief_muted' ? typeof p.value === 'boolean' : Object.hasOwn(p,'value')
    case 'excluded_pages': return Number.isInteger(p.page) && Number(p.page) > 0 && id === p.document_id + ':' + p.page
    case 'disputes': return p.batch ? id === p.id + ':' + p.batch : id === p.id && Array.isArray(p.corrections)
    case 'figures': return hashes.length === 1 && hashes[0] === id && /^image\/(jpeg|png|gif|webp|bmp)$/.test(String(p.mime))
    case 'documents': {
      const media = p.media as Track
      return p.id === id && typeof p.name === 'string' && Number.isInteger(p.page_count) &&
        Array.isArray(p.topics) && Array.isArray(p.scan_pages) && p.source_hash === hashes[0] &&
        (!('media' in p) || !!media && validTrack(media,Number(p.page_count)) &&
          hashes.length === (media.source === 'local' ? 1 : 0))
    }
    case 'units': return p.id === id && id === p.document_id + ':' + p.page && typeof p.text === 'string' &&
      !('point' in p) && JSON.stringify(p.figure_hashes) === JSON.stringify(hashes)
    case 'questions': return p.id === id && !!p.citation && Array.isArray(p.options) && typeof p.prompt === 'string'
    case 'planning': return id === p.id && !hashes.length && validPlan(p)
    case 'memory':
      if (id !== p.id || hashes.length) return false
      if (p.layer === 'L3') return Object.keys(p).length === 3 && id === 'LearnerProfile.md' && typeof p.markdown === 'string'
      if (!uuid.test(id)) return false
      if (p.layer === 'L1') return Object.keys(p).length === 3 && Number.isSafeInteger(p.at) && Number(p.at) >= 0
      return p.layer === 'L2' && Object.keys(p).length === 7 && typeof p.surface === 'string' &&
        ['quiz','practice','visual'].includes(p.surface) &&
        typeof p.session === 'string' && !!p.session && Array.isArray(p.attempts) && p.attempts.length > 0 &&
        p.attempts.every(a => typeof a === 'string' && uuid.test(a)) && new Set(p.attempts).size === p.attempts.length &&
        Number.isInteger(p.uncertain) && Number(p.uncertain) >= 0 && Number(p.uncertain) <= p.attempts.length &&
        Number.isInteger(p.aided) && Number(p.aided) >= 0 && Number(p.aided) <= p.attempts.length
    case 'drills': return id === p.id && hash.test(id) && !hashes.length && typeof p.answer === 'string' &&
      p.answer.length > 0 && p.answer.length <= 16000 && Array.isArray(p.marked) && p.marked.every(Number.isInteger) &&
      (!Object.hasOwn(p,'attempt') || Number.isSafeInteger(p.attempt) && Number(p.attempt) > 0) &&
      Number.isSafeInteger(p.seconds) && Number(p.seconds) >= 0
    case 'media_notes': {
      const text = typeof p.text === 'string' && p.text.trim()
      return Object.keys(p).length === 5 && id === p.id && uuid.test(id) && !hashes.length &&
        typeof p.document_id === 'string' && uuid.test(p.document_id) && Number.isInteger(p.page) && Number(p.page) > 0 &&
        Number.isFinite(p.time) && Number(p.time) >= 0 && Number(p.time) < 360000 &&
        !!text && !text.includes('\0') && Array.from(text).length <= 2000
    }
    case 'strokes': return id === p.id && !hashes.length && validStroke(p)
    case 'attempts': return p.id === id && typeof p.question_id === 'string' && typeof p.batch_token === 'string'
    case 'insights':
    case 'summary_notes':
    case 'summaries':
    case 'threads':
    case 'flashcards':
      if (p.id !== id || typeof p.document_id !== 'string' || !uuid.test(p.document_id) ||
          !Number.isSafeInteger(p.unit_index) || Number(p.unit_index) < 1 ||
          typeof p.fingerprint !== 'string' || !hash.test(p.fingerprint)) return false
      if (k === 'insights') return !hashes.length && Object.keys(p).length === 6 &&
        Number.isSafeInteger(p.topic_index) && Number(p.topic_index) >= 0 &&
        id === p.document_id + ':' + p.unit_index + ':' + p.topic_index && validInsight(p.content)
      if (k === 'summary_notes') return !hashes.length && Object.keys(p).length === 6 &&
        Number.isSafeInteger(p.start) && Number(p.start) >= 0 && id === p.document_id + ':' + p.unit_index + ':' + p.start &&
        typeof p.text === 'string' && !!p.text.trim() && !p.text.includes('\0') && Array.from(p.text).length <= 16000
      if (k === 'summaries') return id === p.document_id + ':' + p.unit_index && typeof p.title === 'string' &&
        Number.isInteger(p.position) && Number(p.position) >= 0
      if (!['source', 'body', 'formula'].includes(String(p.field)) || typeof p.quote !== 'string' ||
          !Number.isInteger(p.start) || Number(p.start) < 0) return false
      return k === 'flashcards' ? typeof p.front === 'string' && typeof p.back === 'string' :
        typeof p.answer === 'string' && typeof p.query === 'string' && typeof p.model === 'boolean'
    default: return p.id === id
  }
}

export function mergeSync(events: SyncEnvelope[]) {
  const union = new Map<string, SyncEnvelope>()
  for (const event of events) {
    if (!valid(event)) throw new Error('Invalid sync event')
    const previous = union.get(event.event_id)
    if (previous && canonical(event) !== canonical(previous)) throw new Error('Conflicting sync event')
    union.set(event.event_id, event)
  }
  const ordered = [...union.values()].sort((a,b) => a.hlc[0] - b.hlc[0] || a.hlc[1] - b.hlc[1] ||
    (a.device_id + a.event_id < b.device_id + b.event_id ? -1 : 1))
  const cleared = new Map<string,number>()
  ordered.forEach((e,i) => {
    if (e.entity_kind === 'memory' && e.op === 'delete') cleared.set(e.space_id,i)
  })
  return ordered.filter((e,i) => e.entity_kind !== 'memory' || !cleared.has(e.space_id) || i >= cleared.get(e.space_id)!)
}

export function compactDocuments(events: SyncEnvelope[]) {
  const tombstones = events.filter(e => e.entity_kind === 'documents' && e.op === 'delete')
  if (!tombstones.length) return events
  const spaces = new Set(tombstones.map(e => e.space_id))
  const deleted = new Set(tombstones.map(e => e.space_id + ':' + e.entity_id))
  const retained = events.filter(({space_id,entity_kind,entity_id,op,payload}) => {
    if (op === 'delete') return true
    const doc = entity_kind === 'documents' ? entity_id : entity_kind === 'questions'
      ? (payload.citation as {document_id:string}).document_id : payload.document_id
    return !deleted.has(space_id + ':' + doc)
  })
  const figures = new Set(retained.filter(e => e.entity_kind === 'units')
    .flatMap(e => e.blob_hashes.map(h => e.space_id + ':' + h)))
  return retained.filter(e => e.entity_kind !== 'figures' || !spaces.has(e.space_id) ||
    figures.has(e.space_id + ':' + e.entity_id))
}

// A device writes the submitted sheet before its attempts. Other devices' clocks can interleave them.
function submissions(events: SyncEnvelope[]) {
  type Sheet = { event: SyncEnvelope; missing: Set<string>; attempts: Set<string> }
  const sheets = new Map<string,Sheet[]>()
  const pending = new Map<string,Sheet>()
  for (const event of events) {
    if (event.op !== 'put') continue
    const {entity_kind,entity_id,payload,device_id} = event
    if (entity_kind === 'session' && entity_id === 'batch' && payload.value !== null) {
      const {batch_token, submitted, ids} = payload.value as Batch
      if (!submitted) continue
      const sheet = {event, missing:new Set(ids), attempts:new Set<string>()}
      pending.set(device_id + ':' + batch_token,sheet)
      if (!sheets.has(batch_token)) sheets.set(batch_token,[])
      sheets.get(batch_token)!.push(sheet)
    } else if (entity_kind === 'attempts') {
      const sheet = pending.get(device_id + ':' + payload.batch_token)
      if (sheet?.missing.delete(String(payload.question_id))) sheet.attempts.add(entity_id)
    }
  }
  const winners = new Map<string,Sheet>()
  for (const [token,candidates] of sheets) {
    const first = candidates.find(sheet => !sheet.missing.size)
    if (first) winners.set(token,first)
    else if (candidates.some(sheet => sheet.attempts.size)) throw new Error('Incomplete submission')
  }
  return winners
}

export function project(events: SyncEnvelope[]): Workspace | null {
  const first = events.find(e => e.entity_kind === 'spaces')
  if (!first || events.some(e => e.space_id !== first.space_id)) throw new Error('Invalid space')
  if (events.some(e => e.entity_kind === 'spaces' && e.op === 'delete')) return null
  const { subject, chapter } = first.payload as Workspace
  const defaults = start({ [subject]: [chapter] })
  const session = {...defaults}
  const rows = new Map<string, SyncEnvelope>()
  const deleted = new Set<string>()
  const submitted = submissions(events)
  const statuses: SyncEnvelope[] = []
  const scored = new Set<string>()
  for (const event of events) {
    const { entity_kind: kind, entity_id: id, op, payload } = event
    const key = kind + ':' + id
    if (kind === 'planning' && /^(file|conquered):/.test(id)) {
      statuses.push(event)
      continue
    }
    if (kind === 'session' && id === 'batch' && op === 'put' && payload.value !== null) {
      const batch = payload.value as Batch
      const winner = submitted.get(batch.batch_token)
      if (winner && winner.event !== event) continue
    }
    if (kind === 'attempts' && op === 'put') {
      const winner = submitted.get(String(payload.batch_token))
      if (winner && !winner.attempts.has(id)) continue
      if (!winner) {
        const item = JSON.stringify([payload.batch_token,payload.question_id])
        if (scored.has(item)) continue
        scored.add(item)
      }
    }
    if (kind === 'drills' && op === 'put') {
      // mergeSync deduplicates submissions by event ID. Offline devices can assign the same ordinal.
      const last = rows.get(key)
      const attempt = last ? Number(last.payload.attempt) + 1 : 1
      rows.set(key, {...event, payload:{...payload, attempt}})
      continue
    }
    if (kind === 'session') Object.assign(session, { [id]: op === 'put' ? structuredClone(payload.value) : defaults[id as keyof Session] })
    else if (op === 'delete') {
      rows.delete(key)
      if (kind === 'documents') deleted.add(id)
    } else rows.set(key, event)
  }
  // Fold file and pause changes by question only after resolving which attempts survived.
  for (const event of statuses) {
    const [field, attempt] = event.entity_id.split(':')
    const source = rows.get('attempts:'+attempt)
    if (!source) continue
    const key = 'mistake:'+field+':'+source.payload.question_id
    if (event.op === 'delete') rows.delete(key)
    else rows.set(key,event)
  }
  const space = { id: first.space_id, subject, chapter, session } as Workspace
  for (const table of tables) {
    if (table === 'disputes') continue
    const entries = [...rows.values()].filter(e => e.entity_kind === table).map(e => ({ ...e.payload }))
    Object.assign(space, { [table]: entries })
  }
  for (const record of space.planning) {
    if (record.kind === 'task' && !rows.has('planning:date:'+record.id.slice(5))) throw new Error('Task has no date')
  }
  space.documents = space.documents.filter(d => !deleted.has(d.id))
  space.memory = space.memory.filter(m => m.layer === 'L3' || (m.layer === 'L1'
    ? rows.has('attempts:' + m.id) : m.attempts.every(id => rows.has('attempts:' + id))))
  const docs = new Map(space.documents.map(d => [d.id, d]))
  for (const doc of docs.values()) doc.excluded_pages = []
  for (const table of tables) {
    if (table === 'disputes') continue
    const entries = space[table].filter(row => !('document_id' in row) ||
      row.document_id === first.space_id || docs.has(row.document_id) ||
      table === 'strokes' && /^passage:[0-9a-f]{64}$/.test(row.document_id))
    Object.assign(space, {[table]:entries})
  }
  space.units = space.units.filter(u => u.page <= docs.get(u.document_id)!.page_count)
  space.questions = space.questions.filter(q => docs.has(q.citation.document_id!))
  const disputes = new Map<string, Workspace['disputes'][number]>()
  for (const { entity_kind, payload } of rows.values()) {
    if (entity_kind === 'excluded_pages') {
      const doc = docs.get(String(payload.document_id))
      if (doc && Number(payload.page) <= doc.page_count) doc.excluded_pages.push(Number(payload.page))
    }
    if (entity_kind === 'disputes') {
      const id = String(payload.id)
      const dispute = disputes.get(id) ?? { id, batches: [], corrections: [] }
      if (payload.batch) dispute.batches.push(String(payload.batch))
      else dispute.corrections = payload.corrections as string[]
      disputes.set(id, dispute)
    }
  }
  space.disputes = [...disputes.values()]
  for (const doc of docs.values()) doc.excluded_pages.sort((a,b) => a-b)
  return space
}
