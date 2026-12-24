import { lessons } from './formats'
import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import type { SyncEnvelope } from '../src/syncEngine'
import { openPane } from './nav'

const vault = (tab:Page, path:string, method='GET', body?:object) =>
  tab.evaluate(async ({path,method,body}) => {
    const module = '/src/localVault.ts'
    return (await import(module)).localRequest(path,method,body)
  }, {path,method,body})

test('Two offline drill submissions converge and keep the unsubmitted local draft next in sequence', async ({page,browser}) => {
  const peer = await browser.newPage()
  await page.goto('/')
  await peer.goto(page.url())
  const {id:space} = await vault(page,'','POST',{subject:'英语',chapter:'阅读'})
  const id = 'd'.repeat(64)
  const root = '/'+space+'/drills'
  const draft = '/'+space+'/drill-drafts/'+id
  const entry = {id, answer:'A', marked:[], seconds:5, attempt:1}
  await vault(page,root,'PUT',entry)
  await vault(peer,'/sync','PUT',await vault(page,'/sync'))
  for (const tab of [page,peer]) await vault(tab,root,'PUT',{...entry,answer:'B',attempt:2})
  await vault(page,draft,'PUT',{...entry,answer:'C',attempt:3})
  await vault(page,'/sync','PUT',await vault(peer,'/sync'))
  const merged = await vault(page,'/sync')
  await vault(peer,'/sync','PUT',merged)
  for (const tab of [page,peer]) expect(await vault(tab,root+'/'+id)).toMatchObject({answer:'B',attempt:3})
  expect(await vault(peer,draft)).toBeNull()
  const next = await vault(page,draft)
  expect(next).toMatchObject({answer:'C',attempt:4})
  await vault(page,root,'PUT',next)
  await vault(peer,'/sync','PUT',await vault(page,'/sync'))
  expect(await vault(peer,root+'/'+id)).toEqual(next)
  await peer.close()
})

for (const edit of ['same answers','conflicting answers','late draft'])
test('a shared draft counts once in review, mastery and memory with '+edit, async ({page,browser}) => {
  const peer = await browser.newPage()
  await page.goto('/')
  await peer.goto(page.url())
  const {id} = await vault(page,'','POST',{subject:'Geography',chapter:'Tides'})
  const root = '/' + id
  await vault(page,root+'/documents','POST',{name:'Ocean',text:'High tide\n\nLow tide'})
  const {draft,questions} = await vault(page,root,'PATCH',{study_mode:'direct_test'})
  await vault(peer,'/sync','PUT',await vault(page,'/sync'))
  const submission = {...draft, sheet:'√,×?', confirm_submission:true}
  const result = await vault(page,root+'/submissions','POST',submission)
  const memory = await vault(page,root+'/memory')
  if (edit === 'late draft') await vault(peer,root+'/draft','PUT',{...draft,sheet:'?,?'})
  else await vault(peer,root+'/submissions','POST',{...submission,sheet:edit==='same answers'?submission.sheet:'×,√'})
  const a = await vault(page,'/sync'), b = await vault(peer,'/sync')
  for (const [tab,archive] of [[page,b],[peer,a]] as const) {
    await vault(tab,'/sync','PUT',archive)
    await vault(tab,'/sync','PUT',archive)
    const merged = await vault(tab,root)
    expect(merged.result.attempts).toHaveLength(2)
    expect(merged.result).toEqual(result)
    expect(await vault(tab,root+'/memory')).toEqual(memory)
    const {events} = await vault(tab,'/sync')
    expect(events.filter((e:SyncEnvelope) => e.entity_kind === 'attempts')).toHaveLength(edit==='late draft'?2:4)
    expect(await vault(tab,root+'/submissions','POST',submission)).toEqual(result)
  }
  await page.reload()
  await openPane(page,'资料与目录')
  await page.getByLabel('切换学习空间').selectOption(id)
  await openPane(page,'学习主区')
  await expect(page.getByRole('heading',{name:'逐题回顾'})).toBeVisible()
  for (const q of questions) await expect(page.locator('[id="'+q.id+'"]')).toContainText(q.prompt)
  await peer.close()
})

test('review follows question IDs when the archive records answers out of order', async ({page,browser}) => {
  await page.goto('/')
  const {id,questions,archive} = await page.evaluate(async path => {
    const {localRequest:run} = await import(path)
    const {id} = await run('','POST',{subject:'Ocean',chapter:'Tides'})
    await run('/'+id+'/documents','POST',{name:'Coast',text:'High tide\n\nLow tide'})
    const {draft,questions} = await run('/'+id,'PATCH',{study_mode:'direct_test'})
    await run('/'+id+'/submissions','POST',{...draft,sheet:'√,×?',confirm_submission:true})
    return {id,questions,archive:await run('/sync','GET')}
  },'/src/localVault.ts')
  const [first,second] = archive.events.filter((e:SyncEnvelope)=>e.entity_kind==='attempts')
  const clock = first.hlc
  first.hlc = second.hlc
  second.hlc = clock
  const peer = await browser.newPage({viewport:page.viewportSize()!})
  await peer.goto(page.url())
  await peer.evaluate(async ({path,archive}) =>
    (await import(path)).localRequest('/sync','PUT',archive),{path:'/src/localVault.ts',archive})
  await peer.goto('/?space='+id)
  await openPane(peer,'学习主区')
  for (const [index,q] of questions.entries()) {
    const review = peer.locator('[id="'+q.id+'"]')
    await expect(review).toContainText(q.prompt)
    await expect(review.getByRole('heading').first()).toContainText('第 '+(index+1)+' 题')
  }
  await peer.close()
})

test('document tombstones beat stale archives without removing another space’s shared file or figure', async ({page,browser}) => {
  const path = '/src/localVault.ts'
  const peer = await browser.newPage()
  await page.goto('/')
  await peer.goto(page.url())
  const files = lessons()
  const {stale,deleted,first,second} = await page.evaluate(async ({path,data}) => {
    const {localRequest:run} = await import(path)
    async function importLesson(chapter:string) {
      const {id} = await run('','POST',{subject:'Sky',chapter})
      const doc = await run('/'+id+'/documents/stream','POST',{
        file:new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'lesson.docx'),stage:async()=>{},
      })
      return {root:'/'+id+'/documents/'+doc.id,hash:doc.figure_hashes[0][0],id}
    }
    const first = await importLesson('Mars')
    const second = await importLesson('Venus')
    const stale = await run('/sync','GET')
    await run(first.root,'DELETE')
    return {first,second,stale,deleted:await run('/sync','GET')}
  },{path,data:files[0].buffer.toString('base64')})
  const state = await peer.evaluate(async ({path,stale,deleted,second}) => {
    const {localRequest:run} = await import(path)
    for (const data of [stale,deleted,stale]) await run('/sync','PUT',data)
    const remaining = await run('/sync','GET')
    const figure = await run(second.root+'/pages/1/figures/'+second.hash,'GET')
    await run(second.root,'DELETE')
    return {remaining,figure,after:await run('/sync','GET')}
  },{path,stale,deleted,second})
  expect(state.figure).toBe('data:image/png;base64,'+files.at(-1)!.buffer.toString('base64'))
  expect(state.remaining.blobs).toEqual(stale.blobs)
  for (const archive of [deleted,state.remaining])
    expect(archive.events.filter((e:SyncEnvelope) =>
      e.space_id === first.id && e.op === 'put').map((e:SyncEnvelope)=>e.entity_kind)).toEqual(['spaces'])
  expect(state.after.blobs).toEqual({})
  await peer.close()
})

test('LocalVault retains original bytes, exclusions and attempts across restart and purges on deletion', async ({page}) => {
  await page.goto('/')
  await expect(page.getByRole('banner')).toContainText('408')
  const id = await page.evaluate(async path => {
    const { localRequest } = await import(path)
    const {id} = await localRequest('', 'POST', {subject: 'Science', chapter: 'Sky'})
    const doc = await localRequest('/'+id+'/documents/stream', 'POST', {
      stage: async () => {}, file: new File(['# Sky\nMoonlight'], 'Sky.md'),
    })
    await localRequest('/'+id, 'PATCH', {study_mode:'direct_test'})
    const { draft } = await localRequest('/'+id,'GET')
    const result = await localRequest('/'+id+'/submissions', 'POST',
      {...draft, sheet:'√', confirm_submission:true})
    await localRequest('/'+id, 'PATCH', {disputed:true, question_id:result.attempts[0].question_id, batch_token:draft.batch_token})
    await localRequest('/'+id+'/documents/'+doc.id, 'PATCH', {excluded_pages:[1]})
    return id
  }, '/src/localVault.ts')
  await page.reload()
  const snapshot = () => page.evaluate(async ({path,id}) => {
    const { localRequest } = await import(path)
    const {events, blobs} = await localRequest('/sync', 'GET')
    return {events:events.filter((e: {space_id:string}) => e.space_id===id), blobs}
  }, {path:'/src/localVault.ts',id})
  const {events,blobs} = await snapshot()
  expect(events.map((e: {entity_kind:string})=>e.entity_kind)).toEqual(expect.arrayContaining(
    ['spaces','documents','units','questions','attempts','disputes','excluded_pages','session']))
  const digest = createHash('sha256').update('# Sky\nMoonlight').digest('hex')
  expect(Object.keys(blobs)).toEqual([digest])
  expect(JSON.stringify(events)).not.toContain('"point"')
  await page.evaluate(async ({path,id}) => (await import(path)).localRequest('/'+id, 'DELETE'), {path:'/src/localVault.ts',id})
  expect(await snapshot()).toEqual({events:[expect.objectContaining({op:'delete',entity_kind:'spaces'})],blobs:{}})
})
test('a peer verifies all bytes before applying a batch and accepts a repeated import once', async ({page,browser}) => {
  await page.goto('/')
  const path = '/src/localVault.ts'
  const {id,archive,question} = await page.evaluate(async path => {
    const {localRequest} = await import(path)
    const {id} = await localRequest('', 'POST', {subject: 'Maps', chapter:'Earth'})
    await localRequest('/'+id+'/documents/stream', 'POST', {
      stage: async () => {}, file: new File(['# Earth\nTwo poles'], 'Earth.md'),
    })
    const {questions} = await localRequest('/'+id, 'PATCH', {study_mode:'direct_test'})
    return {id,archive:await localRequest('/sync','GET'), question:questions[0]}
  }, path)
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const receive = (data: object) => peer.evaluate(async ({path,data}) =>
    (await import(path)).localRequest('/sync','PUT', data), {path,data})
  await expect(receive({...archive,blobs:{[Object.keys(archive.blobs)[0]]:'AQID'}})).rejects.toThrow(/SHA-256/)
  const catalog = () => peer.evaluate(async path => (await import(path)).localRequest('', 'GET'), path)
  expect(await catalog()).toHaveLength(1)
  await receive(archive)
  await receive(archive)
  expect(await catalog()).toHaveLength(2)
  await peer.reload()
  const state = await peer.evaluate(async ({path,id}) => (await import(path)).localRequest('/'+id,'GET'), {path,id})
  expect(state.questions).toEqual([question])
  await peer.close()
})
test('two peers merge five attempts, a disputed batch, original pixels and an excluded page', async ({page,browser}) => {
  const peer = await browser.newPage()
  await page.goto('/')
  await peer.goto(page.url())
  const path = '/src/localVault.ts'
  const {id,seed} = await page.evaluate(async path => {
    const {localRequest:run} = await import(path)
    const {id} = await run('', 'POST', {subject:'Geography',chapter:'Seas'})
    await run('/'+id+'/documents','POST',{name:'Coast',text:'High tide\n\nLow tide'})
    return {id,seed:await run('/sync','GET')}
  },path)
  const receive = (tab:Page,archive:object) => tab.evaluate(async ({path,archive}) =>
    (await import(path)).localRequest('/sync','PUT',archive),{path,archive})
  await receive(peer,seed)
  const files = lessons()
  const doc = await page.evaluate(async ({id,path,data}) => {
    const {localRequest:run} = await import(path)
    const doc = await run('/'+id+'/documents/stream','POST',{
      stage:async()=>{},file:new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'lesson.docx'),
    })
    await run('/'+id+'/documents/'+doc.id,'PATCH',{excluded_pages:[2]})
    return doc
  },{id,path,data:files[0].buffer.toString('base64')})
  const submit = (tab:Page,dispute:boolean) => tab.evaluate(async ({id,path,dispute}) => {
    const {localRequest:run} = await import(path)
    const {draft} = await run('/'+id,'PATCH',{study_mode:'direct_test'})
    const result = await run('/'+id+'/submissions','POST',{...draft, sheet:dispute?'√,×':'√,×,√', confirm_submission:true})
    if (dispute) await run('/'+id,'PATCH',{disputed:true,batch_token:draft.batch_token,question_id:result.attempts[0].question_id})
    await run('/'+id,'PATCH',{study_mode:'learn_then_test'})
    return run('/sync','GET')
  },{id,path,dispute})
  const a = await submit(page,false)
  const b = await submit(peer,true)
  await receive(peer,a)
  await receive(page,b)
  const read = (tab:Page) => tab.evaluate(async ({path,id,doc}) => {
    const {localRequest:run} = await import(path)
    const {personal_history,personal_summary,study_mode} = await run('/'+id,'GET')
    const documents = await run('/'+id+'/documents','GET')
    const pixels = await run('/'+id+'/documents/'+doc.id+'/pages/1/figures/'+doc.figure_hashes[0][0],'GET')
    return {personal_history,personal_summary,documents,pixels,study_mode}
  },{path,id,doc})
  const state = await read(page)
  expect(state.personal_history).toHaveLength(5)
  expect(state.personal_history.filter((a:{feedback:{disputed:boolean}}) => a.feedback.disputed)).toHaveLength(1)
  expect(state.study_mode).toBe('learn_then_test')
  expect(state.documents[1].excluded_pages).toEqual([2])
  expect(state.pixels).toBe('data:image/png;base64,'+files.at(-1)!.buffer.toString('base64'))
  expect(await read(peer)).toEqual(state)
  await peer.close()
})
