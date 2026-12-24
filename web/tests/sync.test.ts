import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { mergeSync, project, tick, type SyncEnvelope } from '../src/syncEngine.ts'
import { replay } from '../src/ledger.ts'

const events: SyncEnvelope[] = JSON.parse(readFileSync(new URL('../../tests/sync.json', import.meta.url), 'utf8'))

test('first complete submission wins as one sheet even with interleaved answers and a late draft', () => {
  const ids = ['q0','q1']
  function sheet(peer:SyncEnvelope, time:number, answer:string, submitted=true):SyncEnvelope {
    return {...peer, entity_kind:'session', entity_id:'batch', event_id:crypto.randomUUID(), hlc:[time,0],
      payload:{value:{ids,batch_token:'a',sheet:answer,revision:1,doubts:{},aids:[],submitted}}}
  }
  const a = sheet(events[3],101,'A,A'), b = sheet(events[6],102,'B,B')
  const late = sheet(events[6],109,'?,?',false)
  const answers = (e:SyncEnvelope, time:number, choice:string) => ids.map((question_id,i):SyncEnvelope => {
    const id = choice+i
    return {...events[3+i],device_id:e.device_id,entity_id:id,event_id:crypto.randomUUID(),hlc:[time+i*3,0],
      payload:{...events[3+i].payload,question_id,id,choice}}
  })
  const left = answers(a,104,'A'), right = answers(b,103,'B')
  assert.throws(() => project(mergeSync([events[0],a,left[0]])), /Incomplete submission/)
  const reset:SyncEnvelope = {...late,event_id:crypto.randomUUID(),payload:{value:null},hlc:[120,0]}
  assert.equal(project(mergeSync([events[0],a,reset]))!.session.batch,null)
  const cleared:SyncEnvelope[] = left.map(e => ({...e,op:'delete',event_id:crypto.randomUUID(),hlc:[119,0],payload:{}}))
  const after = project(mergeSync([events[0],a,b,...left,...right,...cleared,reset]))!
  assert.deepEqual(after.attempts,[])
  assert.equal(after.session.batch,null)
  const trace:SyncEnvelope = {...a,entity_id:crypto.randomUUID(),entity_kind:'memory',event_id:crypto.randomUUID(),
    hlc:[110,0]}
  left[0].entity_id = trace.entity_id
  left[0].payload.id = trace.entity_id
  trace.payload = {id:trace.entity_id,layer:'L1',at:110}
  for (const complete of [true,false]) {
    const history = [events[0],a,b,late,...left.slice(0,complete?2:1),...right,trace]
    const merged = mergeSync([...history,...history].reverse())
    assert.equal(merged.length,history.length)
    const space = project(merged)!
    assert.deepEqual(space.session.batch,(complete?a:b).payload.value)
    assert.deepEqual(space.attempts.map(x=>x.id),complete?[trace.entity_id,'A1']:['B0','B1'])
    assert.deepEqual(space.memory,complete?[trace.payload]:[])
  }
})

test('practice and older records without a sheet count a question only once per batch', () => {
  const first = events[3]
  const peer:SyncEnvelope = {...first, event_id:crypto.randomUUID(), device_id:events[6].device_id,
    entity_id:'other', payload:{...first.payload, id:'other', choice:'B'}}
  const next:SyncEnvelope = {...peer, event_id:crypto.randomUUID(), entity_id:'next',
    hlc:[102,0], payload:{...peer.payload, id:'next', batch_token:'next'}}
  const union = mergeSync([next,peer,events[4],first,events[0]])
  assert.equal(union.length,5)
  assert.deepEqual(project(union)!.attempts.map(a => a.id), ['a0','a1','next'])
})

test('offline drills count distinct submissions after the last clear, even when devices reuse an ordinal', () => {
  const id = 'a'.repeat(64)
  const submit = (time:number, answer:string, attempt?:number):SyncEnvelope => ({
    ...events[0], event_id:crypto.randomUUID(), entity_kind:'drills', entity_id:id, hlc:[time,0],
    payload:{id, answer, marked:[], seconds:0, ...attempt && {attempt}},
  })
  const first = submit(101,'A'), second = submit(102,'B',2), third = submit(103,'C',3)
  const peer = {...submit(104,'B',2), device_id:events[6].device_id}
  const history = [events[0],first,second,third,peer,peer,first]
  const merged = project(mergeSync([...history].reverse()))!
  assert.deepEqual(merged.drills,[{...peer.payload,attempt:4}])
  assert.equal(peer.payload.attempt,2)
  const clear:SyncEnvelope = {...submit(105,'D'), op:'delete', payload:{}}
  assert.deepEqual(project(mergeSync([...history,clear]))!.drills,[])
  const next = submit(106,'A',1)
  assert.deepEqual(project(mergeSync([next,...history,clear,next]))!.drills,[next.payload])
})

test('offline study merges by HLC and device, preserving all attempts and the disputed batch', () => {
  const a = events.slice(0, 6), b = events.slice(6)
  const union = mergeSync([...a, ...b])
  assert.deepEqual(union, mergeSync([...b, ...a, ...b].reverse()))
  assert.deepEqual(tick(90, union.at(-1)!.hlc), [100, 6])
  assert.deepEqual(tick(101, union.at(-1)!.hlc), [101, 0])
  const space = project(union)!
  assert.deepEqual(space.documents[0].excluded_pages, [2])
  assert.deepEqual(space.attempts.map(a => a.id), ['a0','a3','a1','a4','a2'])
  const result = replay(space.attempts, 'a', {
    disputed: space.disputes.flatMap(d => d.batches.map((b): [string,string] => [b, d.id])),
  })
  assert.deepEqual(result.mastery, { t0: 'verified_once', t1: 'needs_remediation', t2: 'needs_remediation',
    t3: 'conflict_suspended', t4: 'needs_remediation' })
  assert.deepEqual(result.queue, ['t1','t2'])
})
test('events preserve immutable identities across encodings, tombstones beat disconnected edits', () => {
  const copy = {...events[0],payload:{chapter:'Light',subject:'Science'}}
  assert.equal(mergeSync([events[0],copy]).length,1)
  assert.throws(() => mergeSync([events[0],{...copy,payload:{}}]))
  assert.throws(() => mergeSync([{...copy,hlc:[NaN, 0]}]))
  assert.throws(() => mergeSync([{...copy,entity_kind:'session',entity_id:'index',payload:{value:{}}}]))
  const tombstone = {...events[0], op:'delete' as const, payload:{}, event_id:crypto.randomUUID()}
  assert.equal(project(mergeSync([tombstone, ...events])),null)
  assert.deepEqual(project(mergeSync([...events, {...tombstone, entity_kind:'documents',entity_id:'d'}]))!.documents,[])
})

test('offline markup and scratch work merge stroke by stroke and follow source deletion', () => {
  const stroke = (question_id: string | null): SyncEnvelope => {
    const id = crypto.randomUUID()
    return {...events[0], entity_id:id, entity_kind:'strokes', event_id:crypto.randomUUID(), hlc:[101,0],
      payload:{id, document_id:'d', unit_index:1, question_id, tool:'pen', width:3, color:'#18181b', points:[[0.2,0.3,0.5]]}}
  }
  const a = stroke(null), b = stroke('q1')
  const erase = {...a, op:'delete' as const, payload:{}, event_id:crypto.randomUUID(), hlc:[102,0] as [number,number]}
  const merged = mergeSync([b,...events,a,b])
  assert.deepEqual(project(merged)!.strokes,project(mergeSync([a,...events,b]))!.strokes)
  assert.deepEqual(project(mergeSync([erase,...merged]))!.strokes,[b.payload])
  assert.deepEqual(project(mergeSync([...merged,{...erase, entity_kind:'documents',entity_id:'d'}]))!.strokes,[])
  assert.throws(() => mergeSync([{...a,payload:{...a.payload,points:[[0,0,3]]}}]))
})

test('SyncEngine rejects duplicate evidence edges, impossible counts and malformed profiles', () => {
  const id = crypto.randomUUID()
  const attempt = crypto.randomUUID()
  const fact: SyncEnvelope = {...events[0],entity_kind:'memory',entity_id:id,
    payload:{id,layer:'L2',surface:'quiz',session:'s',attempts:[attempt],uncertain:1,aided:0}}
  assert.deepEqual(mergeSync([fact]),[fact])
  for (const changes of [{attempts:[attempt,attempt]},{aided:2},{surface:['quiz']},{extra:1}])
    assert.throws(()=>mergeSync([{...fact,payload:{...fact.payload,...changes}}]))
  assert.throws(()=>mergeSync([{...fact,entity_id:'LearnerProfile.md',
    payload:{id:'LearnerProfile.md',layer:'L3',markdown:42}}]))
})

test('SyncEngine keeps the newest valid diagram and rejects invalid anchors or missing focus nodes', () => {
  const document_id = events[0].space_id
  const id = document_id + ':1:1'
  const step = { label: 'Motion', detail: 'A to B', nodes: ['A', 'B'], focus: 0 }
  const steps = [step, { ...step, focus: 1 }]
  const payload = { document_id, id, unit_index: 1, topic_index: 1, fingerprint: 'a'.repeat(64),
    content: { summary: 'First', steps } }
  const first: SyncEnvelope = { ...events[0], entity_kind: 'insights', event_id: crypto.randomUUID(), entity_id: id, payload }
  const latest: SyncEnvelope = { ...first, event_id: crypto.randomUUID(), hlc: [110, 0],
    payload: { ...payload, content: { summary: 'Revised', steps } } }
  assert.deepEqual(project(mergeSync([latest, ...events, first, latest]))!.insights, [latest.payload])
  for (const bad of [
    { content: { summary: 'Invalid', steps: [step, { ...step, focus: 2 }] } },
    { document_id: [document_id] }, { fingerprint: [payload.fingerprint] }, { topic_index: 2 },
  ]) assert.throws(() => mergeSync([{ ...first, payload: { ...payload, ...bad } }]), /Invalid sync event/)
})

const mediaSync = JSON.parse(readFileSync(new URL('../../tests/media_sync.json', import.meta.url), 'utf8'))

test('SyncEngine preserves media note text and requires canonical identifiers', () => {
  const {note, invalidNotes} = mediaSync
  const change = (patch:object): SyncEnvelope => ({...events[0],entity_kind:'media_notes',
    entity_id:note.id,payload:{...note,...patch}})
  for (const patch of invalidNotes) assert.throws(() => mergeSync([change(patch)]), /Invalid sync event/, JSON.stringify(patch))
  const text = '🔍'.repeat(2000)
  assert.equal(mergeSync([change({text})])[0].payload.text,text)
  assert.throws(() => mergeSync([change({text:text+'x'})]), /Invalid sync event/)
})

test('SyncEngine accepts only media with a valid timestamp pair for each document page', () => {
  const {valid, invalid, invalidDocuments, local} = mediaSync
  const doc = events[1]
  const change = (media:unknown, patch = {}): SyncEnvelope => ({...doc, payload:{...doc.payload, media, ...patch}})
  for (const media of valid) assert.deepEqual(project(mergeSync([events[0],change(media)]))!.documents[0].media, media)
  for (const media of [...invalid,local]) assert.throws(() => mergeSync([change(media)]), /Invalid sync event/, JSON.stringify(media))
  for (const patch of invalidDocuments) assert.throws(() => mergeSync([change(valid[0],patch)]), /Invalid sync event/)
  const source_hash = 'a'.repeat(64)
  const recording = change(local,{source_hash})
  assert.throws(() => mergeSync([recording]), /Invalid sync event/)
  assert.throws(() => mergeSync([{...change(valid[0],{source_hash}),blob_hashes:[source_hash]}]), /Invalid sync event/)
  const uploaded = {...recording,blob_hashes:[source_hash]}
  assert.deepEqual(project(mergeSync([events[0],uploaded]))!.documents[0].media,local)
})

test('SyncEngine preserves planning fields and review facts without altering mastery', () => {
  const {valid, invalid} = JSON.parse(readFileSync(new URL('../../tests/planning.json', import.meta.url), 'utf8'))
  const change = (payload: {id:string}): SyncEnvelope => ({...events[0], event_id:crypto.randomUUID(),
    hlc:[101,valid.indexOf(payload) + 1], entity_kind:'planning', entity_id:payload.id, payload})
  const changes: SyncEnvelope[] = valid.map(change)
  const orphaned = project(mergeSync([...events,...changes]))!
  assert.equal(orphaned.planning.some(p => p.kind === 'file' || p.kind === 'conquered'), false)
  const id = valid.find((p:{kind:string}) => p.kind === 'review').attempt
  const history = events.map(e => e.entity_kind === 'attempts' && e.entity_id === 'a1'
    ? {...e, entity_id:id, payload:{...e.payload,id}} : e)
  const space = project(mergeSync([...changes,...history,...changes].reverse()))!
  assert.equal(space.planning.length, valid.length)
  assert.deepEqual(new Set(space.planning), new Set(valid))
  assert.deepEqual(replay(space.attempts,'a'), replay(project(mergeSync(history))!.attempts,'a'))
  for (const p of invalid) assert.throws(() => mergeSync([change(p)]))
  assert.throws(() => mergeSync([{...changes[0],entity_id:'different'}]))
  assert.throws(() => mergeSync([{...changes[0],blob_hashes:['0'.repeat(64)]}]))
})
