import type { reviewReason } from './ledger'
import type { Workspace } from './localVault'
import type { LocalQuestion } from './convention'

export const lanes = ['todo','doing','done'] as const
export type Lane = typeof lanes[number]
export type Rating = 'again' | 'hard' | 'good' | 'easy'
type Review = {id:string; kind:'review'; attempt:string; at:number; choice:string; answer:string; rating:Rating}
export type PlanRecord = Review |
  {id:string; kind:'due'; value:number} |
  {id:string; kind:'category' | 'task' | 'file' | 'date'; value:string} |
  {id:string; kind:'lane'; value:Lane} |
  {id:string; kind:'archived' | 'conquered'; value:boolean}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/
const key = (v:unknown) => typeof v === 'string' && uuid.test(v)
const choice = (v:unknown) => typeof v === 'string' && /^[ABCD√×]$/.test(v)

export function validPlan(p: Record<string,unknown>): p is PlanRecord {
  const {id,kind,value} = p
  if (typeof id !== 'string' || typeof kind !== 'string' || !id.startsWith(kind + ':') ||
      !key(id.slice(kind.length+1))) return false
  if (kind === 'review') return Object.keys(p).length === 7 && key(p.attempt) &&
    Number.isSafeInteger(p.at) && Number(p.at) >= 0 && Number(p.at) < 253370764800000 &&
    choice(p.choice) && choice(p.answer) && typeof p.rating === 'string' &&
    ['again','hard','good','easy'].includes(p.rating) && (p.choice === p.answer || p.rating === 'again')
  if (Object.keys(p).length !== 3) return false
  switch (kind) {
    case 'due': return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) < 253370764800000
    case 'category':
    case 'task': return typeof value === 'string' && !!value && value === value.trim() &&
      Array.from(value).length <= 240 && !/[\u0000-\u001f\u007f]/.test(value)
    case 'date': return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
      value >= '0001-01-01' && value < '9999-12-31' && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().startsWith(value)
    case 'lane': return value === 'todo' || value === 'doing' || value === 'done'
    case 'file': return key(value)
    case 'archived':
    case 'conquered': return typeof value === 'boolean'
    default: return false
  }
}

const day = 86400000
const _SAME_SESSION_DAYS = 0.25

function schedule(due:number, reviews:Review[]) {
  let last = 0, days = 1, ease = 2.5
  const history = reviews.sort((a,b)=>a.at-b.at).map(review => {
    const at = Math.max(last,review.at)
    const {rating} = review
    const guarded = last > 0 && at < due && at - last < day * Math.min(_SAME_SESSION_DAYS,days/2)
    if (guarded && rating !== 'again') return {...review, guarded, due}
    if (rating === 'again') {
      days = 10/1440
      ease = Math.max(1.3,ease - 0.2)
    } else if (rating === 'hard') {
      days = Math.max(1,days*1.2)
      ease = Math.max(1.3,ease - 0.15)
    } else {
      days = days <= 1 ? 3 : days*ease
      if (rating === 'easy') {
        days *= 1.3
        ease = Math.min(3,ease + 0.15)
      }
    }
    days = Math.min(365,days)
    const next = at + Math.round(day*days)
    due = guarded ? Math.min(due,next) : next
    last = at
    return {...review,guarded,due}
  })
  return {due,history}
}

export type PlanEdit =
  | {kind:'review'; id:string; choice:string; rating:Rating}
  | {kind:'task'; id?:string; value:string; date:string}
  | {kind:'category'; id?:string; value:string}
  | {kind:'removeCategory'; id:string}
  | {kind:'lane'; id:string; value:Lane | -1 | 1}
  | {kind:'file'; id:string; value:string}
  | {kind:'conquered' | 'archived'; id:string; value:boolean}
export type StudyPlan = ReturnType<typeof studyPlan>
export class ArchivedTaskError extends Error {}

type FollowUp = Workspace['attempts'][number] & {reason: NonNullable<ReturnType<typeof reviewReason>>}
export function studyPlan(space:Workspace, bank:Map<string,LocalQuestion>, wrong:FollowUp[],
                          times:Map<string,number>, edit?:PlanEdit) {
  const entries = new Map<string,FollowUp>()
  for (const a of wrong) if (!entries.has(a.question_id)) entries.set(a.question_id,a)
  const records = new Map(space.planning.map(p => [p.id,p]))
  const ids = new Map(space.attempts.map(a => [a.id,a.question_id]))
  function laneOf(id:string) {
    const lane = records.get('lane:'+id)
    return lane?.kind === 'lane' ? lane.value : 'todo'
  }
  function isArchived(id:string) {
    const row = records.get('archived:'+id)
    return row?.kind === 'archived' && row.value
  }
  if (edit) {
    const id = edit.id === undefined ? crypto.randomUUID() : edit.id
    const {kind} = edit
    function put(row:PlanRecord) {
      if (!validPlan(row)) throw new Error('Invalid planning record')
      records.set(row.id,row)
    }
    switch (kind) {
      case 'task':
      case 'category':
        if (edit.id !== undefined && !records.has(kind+':'+id)) throw new Error('Unknown item')
        put({kind,id:kind+':'+id,value:edit.value.trim()})
        if (kind === 'task') put({kind:'date',id:'date:'+id,value:edit.date})
        break
      case 'removeCategory':
        if (!records.delete('category:'+id)) throw new Error('Unknown category')
        break
      case 'lane':
      case 'archived': {
        if (!records.has('task:'+id)) throw new Error('Unknown task')
        if (edit.kind === 'lane') {
          if (isArchived(id)) throw new ArchivedTaskError('Task is archived')
          const step = edit.value
          const value = step === -1 || step === 1
            ? lanes[Math.max(0,Math.min(lanes.length-1,lanes.indexOf(laneOf(id))+step))] : step
          put({kind:'lane',id:'lane:'+id,value})
        } else put({...edit,id:kind+':'+id})
        break
      }
      case 'file':
      case 'conquered':
      case 'review': {
        const mistake = wrong.find(a => a.id === id)
        if (!mistake) throw new Error('Unknown mistake')
        if (kind === 'review') {
          const {answer,options} = bank.get(mistake.question_id)!
          const {choice,rating} = edit
          if (!(options.length === 2 ? '√×' : 'ABCD').includes(choice)) throw new Error('Invalid choice')
          put({kind, id:'review:'+crypto.randomUUID(), attempt:id, at:Date.now(),
            choice, answer, rating:choice === answer ? rating : 'again'})
        } else {
          const previous = space.planning.find(p => p.kind === kind && ids.get(p.id.slice(kind.length+1)) === mistake.question_id)
          const recordId = previous?.id ?? kind+':'+id
          if (kind === 'file' && edit.value === '') records.delete(recordId)
          else {
            if (kind === 'file' && !records.has('category:'+edit.value)) throw new Error('Unknown category')
            put({...edit,id:recordId})
          }
        }
        break
      }
      default: throw new Error('Unknown planning operation')
    }
    space.planning = Array.from(records.values())
  }
  const mistakes = Array.from(entries.values(), ({id,question_id,choice,reason}) => ({
    id, choice, reason, question:bank.get(question_id)!, conquered:false, category:'', reviews:[] as Review[],
  }))
  const byQuestion = new Map(mistakes.map(m => [m.question.id,m]))
  const tasks: {id:string; title:string; date:string; lane:Lane; archived:boolean}[] = []
  const categories: {id:string; title:string}[] = []
  for (const row of space.planning) {
    const key = row.id.slice(row.kind.length+1)
    if (row.kind === 'category') categories.push({id:key,title:row.value})
    if (row.kind === 'task') {
      const date = records.get('date:'+key)
      if (date?.kind !== 'date') throw new Error('Task has no date')
      tasks.push({id:key,title:row.value,date:date.value,lane:laneOf(key),archived:isArchived(key)})
    }
    const m = byQuestion.get(ids.get(row.kind === 'review' ? row.attempt : key)!)
    if (!m) continue
    if (row.kind === 'review') m.reviews.push(row)
    if (row.kind === 'file' && records.has('category:'+row.value)) m.category = row.value
    if (row.kind === 'conquered') m.conquered = row.value
  }
  return {tasks,categories,mistakes:mistakes.map(({reviews,...m}) => {
    const first = records.get('due:'+m.id)
    if (first?.kind === 'due') return {...m,...schedule(first.value,reviews)}
    // Older attempts and corrected answer keys have no original local midnight.
    const at = times.get(m.id)
    if (at === undefined) throw new Error('Missing attempt clock')
    return {...m,...schedule(at+day,reviews)}
  }).sort((a,b) => a.due - b.due)}
}
