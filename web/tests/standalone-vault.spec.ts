import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { BatchResult, Space, Workbench } from '../src/api'

test('LocalVault reopens a split question with an old draft and retires its count quiz after submission', async ({page}) => {
  await page.goto('/')
  const current = await page.evaluate(async module => {
    const {localRequest} = await import(module) as typeof import('../src/localVault')
    type Envelope = import('../src/syncEngine').SyncEnvelope
    const space = crypto.randomUUID(), device = crypto.randomUUID(), doc = crypto.randomUUID()
    const path = '/' + space, events:Envelope[] = []
    function put(entity_kind:Envelope['entity_kind'], entity_id:string, payload:Envelope['payload']) {
      events.push({entity_kind,entity_id,payload,op:'put',space_id:space,device_id:device,event_id:crypto.randomUUID(),
        hlc:[Date.now(),events.length],blob_hashes:[]})
    }
    const pages = ['---\ndoc_type: 题目\n---','## 题目\n从队头删除的结构是？','## 选项\nA. 数组  B. 队列  C. 树  D. 栈','## 参考答案\nB']
    put('spaces',space,{subject:'考研',chapter:'线性表'})
    put('session','coverage',{value:{考研:['线性表']}})
    put('documents',doc,{id:doc,name:'q001.md',page_count:4,chapter:'线性表',topics:['线性表'],scan_pages:[]})
    pages.forEach((text,i) => put('units',doc+':'+(i+1),{document_id:doc,id:doc+':'+(i+1),page:i+1,text,label:'Page '+(i+1),figure_hashes:[]}))
    const id = doc+':old:2:suffix'
    put('questions',id,{id,prompt:'旧题',topic:'原始片段',options:['√','×'],variant:false,answer:'√',explanation:'原文',
      verification_status:'rule_verified',citation:{document_id:doc,document:'q001.md',page:2,page_text:pages[1],
        passage:pages[1],label:'Page 2',figure_hashes:[]}})
    put('session','study_mode',{value:'direct_test'})
    put('session','batch',{value:{batch_token:crypto.randomUUID(),sheet:'√',submitted:false,ids:[id],revision:1,doubts:{},aids:[]}})
    await localRequest('/sync','PUT',{events,blobs:{}})
    const previous = await localRequest<Workbench>(path,'GET')
    const result = await localRequest<BatchResult>(path+'/submissions','POST',{...previous.draft,confirm_submission:true})
    const reading = await localRequest<Workbench>(path,'PATCH',{study_mode:'learn_then_test'})
    const next = await localRequest<Workbench>(path,'PATCH',{restart_batch:previous.draft!.batch_token})
    return {previous,result,reading,next}
  }, '/src/localVault.ts')
  expect(current.previous.draft?.sheet).toBe('√')
  expect(current.result.summary.evidence).toEqual({})
  expect(current.reading.personal_history).toHaveLength(1)
  expect(current.reading.cards).toHaveLength(1)
  expect(current.reading.cards[0].citation?.passage).toContain('B. 队列')
  expect(current.next.questions).toMatchObject([{prompt:'从队头删除的结构是？',options:['数组','队列','树','栈']}])
})

test('LocalVault retains a new drill draft across history deletion without restoring the submitted one', async ({page}) => {
  await page.goto('/')
  const change = await page.evaluate(async module => {
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const space = await localRequest<Space>('', 'POST', {subject:'考研',chapter:'英语'})
    const path = '/' + space.id, id = 'e'.repeat(64)
    const draft = path + '/drill-drafts/' + id
    const entry = {id, answer:'B', marked:[], seconds:1, attempt:1}
    await localRequest(draft,'PUT',entry)
    await localRequest(path+'/drills','PUT',entry)
    const submitted = await localRequest(draft,'GET')
    await localRequest(draft,'PUT',{...entry,answer:'D',attempt:2})
    await localRequest(path+'/history','DELETE',{confirm:true})
    const saved = await localRequest(path+'/drills/'+id,'GET')
    const retained = await localRequest<typeof entry>(draft,'GET')
    await localRequest(path+'/drills','PUT',retained)
    return {submitted, saved, retained, latest:await localRequest(path+'/drills/'+id,'GET')}
  }, '/src/localVault.ts')
  expect(change).toMatchObject({submitted:null, saved:null, retained:{answer:'D',attempt:1}, latest:{answer:'D',attempt:1}})
})

test('LocalVault keeps same-line choices together and blocks source previews until submission', async ({page}) => {
  await page.goto('/')
  const sample = readFileSync('tests/banks/11408/q001.md','utf8')
  const change = await page.evaluate(async ({module, sample}) => {
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const space = await localRequest<Space>('', 'POST', {subject:'考研',chapter:'队列'})
    const path = '/' + space.id
    const doc = await localRequest<{page_count:number}>(path+'/documents','POST',{name:'q001.md',text:sample})
    const quiz = await localRequest<Workbench>(path,'PATCH',{study_mode:'direct_test'})
    const locked = await localRequest(path+'/retrieval','GET')
    const errors = []
    for (const [url,method,body] of [
      [path,'PATCH',{study_mode:'learn_then_test'}], [path,'PATCH',{position:0}],
      [path+'/retrieval','PUT',{provider:'local',backend:'sqlite'}], [path+'/retrieval','POST',{}],
    ] as const) errors.push(await localRequest(url,method,body).then(()=>'accepted', (e:Error)=>e.message))
    const result = await localRequest<BatchResult>(path+'/submissions','POST',{...quiz.draft,sheet:'B',confirm_submission:true})
    return {doc,quiz,locked,errors,result,opened:await localRequest(path+'/retrieval','GET')}
  }, {module:'/src/localVault.ts', sample})
  expect(change.doc.page_count).toBe(1)
  expect(change.quiz.questions).toMatchObject([{options:['3','4','5','6'],verification_status:'unverified'}])
  expect(JSON.stringify(change.quiz)).not.toMatch(/容量减一|参考答案|doc_type/)
  expect(change.locked).toMatchObject({quiz_pending:true})
  for (const reason of change.errors) expect(reason).toContain('交卷')
  expect(change.result.attempts).toMatchObject([{choice:'B',correct:null}])
  expect(change.opened).not.toHaveProperty('quiz_pending')
})

test('a draft appends one ordered session event, rejects stale data and restores on another device', async ({ page, browser }) => {
  await page.goto('/')
  const change = await page.evaluate(async module => {
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const { id } = await localRequest<Space>('', 'POST', { subject: '地理', chapter: '水位' })
    const path = '/' + id
    await localRequest(path + '/documents', 'POST', { name: '河流.txt', text: '每天早晨记录水位。' })
    const { draft } = await localRequest<Workbench>(path, 'PATCH', { study_mode: 'direct_test' })
    const before = await localRequest<import('../src/syncVault').Archive>('/sync', 'GET')
    const saved = await localRequest(path + '/draft', 'PUT', { ...draft, sheet: '√' })
    const stale = await localRequest(path + '/draft', 'PUT', { ...draft, sheet: '×' })
      .then(() => 'accepted', (error: Error) => error.message)
    const archive = await localRequest<import('../src/syncVault').Archive>('/sync', 'GET')
    return { path, saved, stale, archive, count: before.events.length }
  }, '/src/localVault.ts')
  expect(change.stale).toContain('其他窗口')
  expect(change.saved).toMatchObject({ revision: 1, sheet: '√' })
  const delta = change.archive.events.slice(change.count)
  expect(delta).toHaveLength(1)
  expect(delta[0]).toMatchObject({ entity_kind: 'session', entity_id: 'batch', op: 'put', payload: { value: change.saved } })
  expect(delta[0].hlc).not.toEqual(change.archive.events[change.count - 1].hlc)
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const restored = await peer.evaluate(async ({ path, archive }) => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    await localRequest('/sync', 'PUT', archive)
    return localRequest<Workbench>(path, 'GET')
  }, change)
  expect(restored.draft).toEqual(change.saved)
  expect(restored.questions).toHaveLength(1)
  await peer.close()
})

test('LocalVault isolates identically named documents, excludes pages and purges one space', async ({ page }) => {
  await page.goto('/')
  const ids = await page.evaluate(async () => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const ids: string[] = []
    for (const subject of ['甲', '乙']) {
      const { id } = await localRequest<Space>('', 'POST', { subject, chapter: '记忆' })
      ids.push(id)
      const path = '/' + id + '/documents'
      const doc = await localRequest<{ id: string }>(path, 'POST', { name: '讲义', text: subject + ' 的提取练习。\n\n禁用段落' })
      await localRequest(path + '/' + doc.id, 'PATCH', { excluded_pages: [2] })
      const quiz = await localRequest<Workbench>('/' + id, 'PATCH', { study_mode: 'direct_test' })
      await localRequest('/' + id + '/submissions', 'POST', { ...quiz.draft, sheet: '?', confirm_submission: true })
      const retry = await localRequest<Workbench>('/' + id, 'PATCH', { restart_batch: quiz.draft!.batch_token })
      await localRequest('/' + id + '/draft', 'PUT', { ...retry.draft, sheet: '跳' })
    }
    return ids
  })
  await page.reload()
  const result = await page.evaluate(async ([left, right]) => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const read = (id: string) => localRequest<Workbench>('/' + id, 'GET')
    const before = (await read(left)).draft!.sheet
    await localRequest('/' + left, 'DELETE')
    const gone = await read(left).then(() => false, (error: Error) => error.message)
    const quiz = await read(right)
    await localRequest('/' + right + '/submissions', 'POST', { ...quiz.draft, confirm_submission: true })
    const sibling = await localRequest<Workbench>('/' + right, 'PATCH', {study_mode:'learn_then_test'})
    const remaining = sibling.cards.map(card => card.body)
    return { before, gone, remaining, attempts: sibling.personal_history.length, sheet: quiz.draft!.sheet }
  }, ids)
  expect(result).toEqual({ before: '跳', gone: '学习空间不存在', remaining: ['乙 的提取练习。'], attempts: 2, sheet: '跳' })
})

test('a dispute suspends a result across reloads and correction replays the original attempt once', async ({ page }) => {
  await page.goto('/')
  const state = await page.evaluate(async () => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const [demo] = await localRequest<Space[]>('', 'GET')
    const path = '/' + demo.id
    const quiz = await localRequest<Workbench>(path, 'PATCH', { study_mode: 'direct_test' })
    const body = { ...quiz.draft, sheet: 'B,B,D,C,B', confirm_submission: true }
    const result = await localRequest<BatchResult>(path + '/submissions', 'POST', body)
    const retry = await localRequest<BatchResult>(path + '/submissions', 'POST', body)
    const item = { question_id: quiz.questions[0].id, batch_token: quiz.draft!.batch_token }
    await localRequest(path, 'PATCH', { ...item, disputed: true })
    return { path, item, counts: result.summary.counts, previous: retry.previous }
  })
  expect(state.counts).toEqual({ right: 4, wrong: 1 })
  expect(state.previous).toEqual([])
  await page.reload()
  const replay = await page.evaluate(async ({ path, item }) => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const paused = await localRequest<Workbench>(path, 'GET')
    const fixed = await localRequest<Workbench>(path, 'PATCH', { ...item, disputed: false, corrected_answer: 'B' })
    const retry = await localRequest<Workbench>(path, 'PATCH', { restart_batch: item.batch_token })
    const again = await localRequest<BatchResult>(path + '/submissions', 'POST',
      { ...retry.draft, sheet: 'B,B,D,C,B', confirm_submission: true })
    return { paused: paused.result!.summary.mastery, counts: fixed.result!.summary.counts,
      excluded: paused.result!.feedback[0]!.correct, corrections: again.feedback[0]!.corrections,
      original: fixed.result!.attempts[0].correct, corrected: fixed.result!.feedback[0]!.correct }
  }, state)
  expect(replay.paused['栈的先进后出']).toBe('conflict_suspended')
  expect(replay.counts).toEqual({ right: 5 })
  expect(replay.original).toBe(false)
  expect(replay.corrected).toBe(true)
  expect(replay.excluded).toBeNull()
  expect(replay.corrections).toEqual(['A', 'B'])
})

test('excluding a source preserves other draft slots while the closed quiz blocks mode and search', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const { id } = await localRequest<Space>('', 'POST', { subject: '化学', chapter: '元素' })
    const path = '/' + id
    const source = await localRequest<{ id: string }>(path + '/documents', 'POST', {
      name: '周期表', text: '氢的符号为 H。\n\n氦的符号为 He。',
    })
    const change = (study_mode: string) => localRequest<Workbench>(path, 'PATCH', { study_mode })
    const original = await change('direct_test')
    await localRequest(path + '/draft', 'PUT', { ...original.draft, sheet: '?,√' })
    const denied = await change('practice_one_by_one').then(() => false, (e:Error) => e.message.includes('交卷'))
    const doc = path + '/documents/' + source.id
    await localRequest(doc, 'PATCH', { excluded_pages: [1] })
    const updated = await change('direct_test')
    const blocked = await localRequest(path + '/search', 'POST', { query: '氢' }).then(() => false, (e:Error) => e.message.includes('交卷'))
    await localRequest(path + '/submissions','POST',{...updated.draft,confirm_submission:true})
    const hits = await localRequest(path + '/search', 'POST', { query: '氢' })
    await localRequest(doc, 'DELETE')
    const empty = await localRequest<Workbench>(path, 'GET')
    return {
      sheet: updated.draft!.sheet, same: updated.questions[0].id === original.questions[1].id,
      denied, blocked, pending: updated.pending_retests, hits, count: empty.cards.length, draft: empty.draft,
    }
  })
  expect(result).toEqual({ sheet: '√', same: true, denied:true, blocked:true, pending: [], hits: [], count: 0, draft: null })
})

test('manual keys, pre-submission help and stale edits cannot create independent evidence', async ({ page }) => {
  await page.goto('/')
  const outcome = await page.evaluate(async () => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const { id } = await localRequest<Space>('', 'POST', { subject: '声学', chapter: '振动' })
    const path = '/' + id
    const doc = await localRequest<{ id: string }>(path + '/documents', 'POST', { name: '乐理', text: '频率越高，音调越高。' })
    await localRequest(path + '/questions', 'POST', { document_id: doc.id, page: 1, topic: '振动', prompt: '频率越高音调越高',
      options: ['√', '×'], answer: '√', confirm: true })
    const quiz = await localRequest<Workbench>(path, 'PATCH', { study_mode: 'direct_test' })
    const item = { batch_token: quiz.draft!.batch_token, question_id: quiz.questions[0].id }
    await localRequest(path, 'PATCH', { ...item, doubt: '复习原文' })
    const aided = await localRequest<Workbench>(path, 'PATCH', { ...item, confirm_aid: true })
    const sheet = aided.assistance[item.question_id].answer + ',√'
    await localRequest(path + '/draft', 'PUT', { ...quiz.draft, sheet })
    const stale = await localRequest(path + '/draft', 'PUT', { ...quiz.draft, sheet: '?,?' }).then(() => false, () => true)
    const result = await localRequest<BatchResult>(path + '/submissions', 'POST', { ...quiz.draft, sheet, confirm_submission: true })
    return { stale, doubts: result.doubts[item.question_id], evidence: result.summary.evidence, counts: result.summary.counts }
  })
  expect(outcome).toEqual({ stale: true, doubts: ['复习原文'], evidence: {}, counts: { right: 1, unverified: 1 } })
})
