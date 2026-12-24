import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'
import type { Action, BatchResult, Space, Workbench } from '../src/api'
import type { LocalQuestion } from '../src/convention'
import type { Archive } from '../src/syncVault'
import type { LocalBank } from '../src/packs/examBank'
import { openPane } from './nav'

test('Nested banks inherit unambiguous earlier submissions, drafts and ink without crossing folders', async ({page}) => {
  await page.goto('/')
  const options = 'A. 甲\nB. 乙\nC. 丙\nD. 丁'
  const oldKey = (n:number) => createHash('sha256').update(JSON.stringify(
    ['11408','408',['Unit','q00'+n+'.md'],'练习 '+n+'\n'+options,'材料']
  )).digest('hex')
  const keys = [1,2,3,4].map(oldKey)
  const space = await page.evaluate(async ([submitted,draft,ink,ambiguous]) => {
    const {localRequest:run} = await import('../src/localVault.ts')
    const {id} = await run<Space>('', 'POST', {subject:'计算机',chapter:'队列',domain:{pack:'11408',preset:'',skills:[]}})
    const path = '/' + id
    for (const key of [submitted,ambiguous])
      await run(path+'/drills','PUT',{id:key,answer:'B',marked:[],seconds:5,attempt:1})
    await run(path+'/drill-drafts/'+draft,'PUT',{id:draft,answer:'D',marked:[],seconds:20,attempt:1})
    const target = {document_id:'passage:'+ink,unit_index:1,question_id:null}
    const stroke = {id:crypto.randomUUID(),tool:'pen',color:'#222222',width:2,points:[[0,0,0.5]]}
    await run(path+'/ink/edit','POST',{target,add:[stroke],remove:[]})
    return id
  },keys)
  await page.goto('/?space='+space)
  await openPane(page,'学习主区')
  const practice = page.getByRole('region',{name:'学科练习'})
  const card = (n:number) => strToU8('---\ndoc_type: 题目\n科目: 408\n模块: 选择\n---\n## 材料\n材料\n## 题目\n练习 '+n+
    '\n## 选项\n'+options+'\n## 参考答案\nB')
  const open = (files:Record<string,Uint8Array>) => practice.getByLabel('打开题库 ZIP').setInputFiles({
    name:'bank.zip',mimeType:'application/zip',buffer:Buffer.from(zipSync(files))})
  const next = practice.getByRole('button',{name:'下一题'})
  const submit = practice.getByRole('button',{name:'核对答案'})
  await open({'Unit/q005.md':card(5)})
  await expect(practice).toContainText('练习 5')
  await practice.getByRole('radio').nth(1).check()
  await submit.click()
  await expect(practice).toContainText('已练 1 次')
  const files:Record<string,Uint8Array> = {'DeepTutor-v2/B/Unit/q004.md':card(4)}
  for (let n=1;n<=5;n++) files['DeepTutor-v2/A/Unit/q00'+n+'.md'] = card(n)
  await open(files)
  await expect(practice).toContainText('A/Unit/q001.md')
  await expect(practice).toContainText('已练 1 次')
  await next.click()
  await expect(practice.getByRole('radio').nth(3)).toBeChecked()
  await expect(submit).toBeEnabled()
  const state = await page.evaluate(async id => {
    const {localRequest:run} = await import('../src/localVault.ts')
    const {items} = await run<LocalBank>('/'+id+'/exam-bank/11408','GET')
    const target = {document_id:'passage:'+items[2].id,unit_index:1,question_id:null}
    return {ids:items.map(q=>q.id),ink:await run('/'+id+'/ink/read','POST',{target})}
  },space)
  expect(state.ids.slice(0,3)).toEqual(keys.slice(0,3))
  expect(state.ink).toHaveLength(1)
  expect(new Set(state.ids).size).toBe(6)
  expect(state.ids).not.toContain(keys[3])
  expect(state.ids).not.toContain(oldKey(5))
})

test('The optional chapter stores a verifiable initial item and two different applications per topic', async ({ page }) => {
  await page.goto('/')
  const state = await page.evaluate(async () => {
    const { localRequest: run } = await import('../src/localVault.ts')
    const create = () => run<Workbench>('', 'POST', { sample:'11408' })
    const first = await create()
    const reopened = await create()
    const { events } = await run<Archive>('/sync', 'GET')
    const bank = events.filter(e => e.space_id === first.id && e.entity_kind === 'questions')
      .map(e => e.payload as LocalQuestion)
    return { id:first.id, reopened:reopened.id, selected:first.questions, bank }
  })
  expect(state.reopened).toBe(state.id)
  expect(state.selected).toHaveLength(1)
  expect(state.selected[0]).not.toHaveProperty('answer')
  expect(state.selected[0]).not.toHaveProperty('citation')
  expect(state.bank).toHaveLength(30)
  expect(new Set(state.bank.map(q => q.prompt)).size).toBe(30)
  expect(new Set(state.bank.map(q => q.topic)).size).toBe(10)
  const solutions = [
    ['3','2','10'], ['9','1','7'], ['5','9','15'], ['C','B','E'], ['D','E','D'],
    ['3','3','4'], ['5','2','6'], ['4','1','7'], ['5','4','6'], ['2','0','3'],
  ]
  solutions.forEach((expected, i) => {
    const items = state.bank.filter(q => q.citation.page === i+1)
    expect(new Set(items.map(q => q.topic)).size).toBe(1)
    expect(items.map(q => q.variant)).toEqual([false,true,true])
    expect(items.map(q => q.options['ABCD'.indexOf(q.answer)])).toEqual(expected)
    for (const item of items) {
      expect(item.verification_status).toBe('rule_verified')
      expect(new Set(item.options).size).toBe(4)
      expect(item.citation.page_text).toContain(item.citation.passage)
      expect(item.hints).toHaveLength(2)
    }
  })
})

test('Repeated notes share original exercises and cannot supply a second copy of a seen variant', async ({page}) => {
  await page.goto('/')
  const state = await page.evaluate(async () => {
    const { localRequest:run } = await import('../src/localVault.ts')
    const root = '/' + (await run<Space>('', 'POST', { subject:'操作系统', chapter:'分页',
      domain:{pack:'11408',preset:'',skills:[]} })).id
    const change = (action:Action) => run<Workbench>(root,'PATCH',action)
    const upload = (name:string) => run<{id:string}>(root + '/documents','POST',
      { name, text:'比较 LRU 和 FIFO 的缺页次数。\n```py\n# BFS\n```' })
    const first = await upload('教材')
    const second = await upload('笔记')
    const quiz = await change({study_mode:'direct_test'})
    const result = await run<BatchResult>(root+'/submissions','POST',{...quiz.draft,sheet:'B?,C?',confirm_submission:true})
    const topic = result.attempts[0].topic
    const practice = async () => (await change({practice:topic,round_token:quiz.draft!.batch_token})).practice!
    const a = await practice()
    await change({practice_token:a.batch_token,response:'C'})
    const b = await practice()
    const final = await change({practice_token:b.batch_token,response:'A'})
    await run(root+'/documents/'+first.id,'PATCH',{excluded_pages:[1]})
    const generated = await change({generate_quiz:{chapters:['分页'],topics:['分页'],count:2,output_language:'zh-CN'}})
    const repeat = await run<BatchResult>(root+'/submissions','POST',{...generated.draft,sheet:'B,C',confirm_submission:true})
    await run(root+'/documents/'+first.id,'DELETE')
    const reopened = await run<Workbench>(root,'GET')
    return {questions:quiz.questions,result,second:second.id,generated:generated.questions,repeat,reopened:reopened.result!,
      a:a.prompt,b:b.prompt,missing:final.result!.missing_topics,mastery:final.result!.summary.mastery[topic]}
  })
  expect(state.questions).toHaveLength(2)
  expect(state.result.attempts.map(a => a.correct)).toEqual([true,true])
  expect(state.a).toContain('第一次换出的页号')
  expect(state.b).toContain('2 个空页框')
  expect(state.mastery).toBe('provisionally_mastered')
  expect(state.missing).toContain('LRU 页面置换')
  expect(state.generated.map(q => q.prompt)).toEqual(state.questions.map(q => q.prompt))
  expect(state.generated.every(q => q.id.includes(state.second))).toBe(true)
  expect(state.generated.map(q => q.previous_attempts)).toEqual([1,1])
  expect(state.repeat.summary.counts.right).toBe(2)
  expect(state.repeat.summary.evidence).toEqual({})
  expect(state.repeat.previous).toEqual([])
  expect(state.repeat.retests).toEqual([])
  expect(state.reopened.summary.evidence).toEqual({})
})

test('Mounting the matching pack enables existing notes, unmounting keeps history but retires its exercises', async ({page}) => {
  await page.goto('/')
  const state = await page.evaluate(async () => {
    const { localRequest:run } = await import('../src/localVault.ts')
    const root = '/' + (await run<Space>('', 'POST', {subject:'操作系统',chapter:'分页'})).id
    const mount = (pack:string) => run<Workbench>(root+'/domain','PUT',{pack,preset:'',skills:[]})
    const quiz = () => run<Workbench>(root,'PATCH',{study_mode:'direct_test'})
    const submit = (active:Workbench, sheet:string) => run<BatchResult>(root+'/submissions','POST',
      {...active.draft,sheet,confirm_submission:true})
    await run(root+'/documents','POST',{name:'笔记',text:'LRU 置换最久没有使用的页面。'})
    const plain = await quiz()
    const initial = await submit(plain,'√')
    await mount('11408')
    const applied = await quiz()
    const verified = await submit(applied,'B')
    const practice:Action = {practice:'LRU 页面置换',round_token:root.slice(1)}
    const active = (await run<Workbench>(root,'PATCH',practice)).practice!
    await run(root,'PATCH',{practice_token:active.batch_token,selection:'C'})
    const removed = await mount('')
    const ordinary = await quiz()
    const ordinaryResult = await submit(ordinary,'√')
    await mount('11408')
    const resumed = (await run<Workbench>(root,'PATCH',practice)).practice!
    const restored = await quiz()
    return {plain:plain.questions,initial,applied:applied.questions,verified,removed,ordinary:ordinary.questions,
      ordinaryResult,restored:restored.questions,resumed,token:active.batch_token}
  })
  expect(state.plain).toMatchObject([{verification_status:'unverified'}])
  expect(state.initial.summary.evidence).toEqual({})
  expect(state.applied).toMatchObject([{verification_status:'rule_verified'}])
  expect(state.verified.summary.mastery['LRU 页面置换']).toBe('verified_once')
  expect(state.removed.questions).toEqual([])
  expect(state.removed.personal_history).toHaveLength(2)
  expect(state.removed.personal_history[1].attempt.correct).toBe(true)
  expect(state.removed.personal_summary!.evidence).toEqual({})
  expect(state.removed.practice).toBeNull()
  expect(state.removed.pending_retests).toEqual([])
  expect(state.removed.recommendations.map(r => r.topic)).not.toContain('LRU 页面置换')
  expect(state.ordinary).toMatchObject([{id:state.plain[0].id,previous_attempts:1}])
  expect(state.ordinaryResult.previous.map(item => item.attempt.question_id)).toEqual([state.plain[0].id])
  expect(state.resumed).toMatchObject({batch_token:state.token,sheet:'C'})
  expect(state.restored).toMatchObject([{id:state.applied[0].id,previous_attempts:1}])
})

test('Historical source judgments stay readable after sync without granting mastery or being reused', async ({page}) => {
  await page.goto('/')
  const state = await page.evaluate(async () => {
    const { localRequest:run } = await import('../src/localVault.ts')
    const {id} = await run<Space>('', 'POST', {subject:'地理',chapter:'纬度'})
    await run('/'+id+'/documents','POST',{name:'讲义',text:'纬线与赤道平行。'})
    const quiz = await run<Workbench>('/'+id,'PATCH',{study_mode:'direct_test'})
    await run('/'+id+'/submissions','POST',{...quiz.draft,sheet:'√',confirm_submission:true})
    const {events} = await run<Archive>('/sync','GET')
    const active = quiz.questions[0].id, old = active.replace(/:recall$/,':suffix')
    const restored = crypto.randomUUID()
    const archive = JSON.parse(JSON.stringify(events.filter(e => e.space_id === id)).replaceAll(id, restored)
      .replaceAll(active,old)) as Archive['events']
    for (const event of archive) {
      event.event_id = crypto.randomUUID()
      if (event.entity_kind === 'questions') Object.assign(event.payload, {verification_status:'rule_verified',prompt:'旧原文判断'})
      if (event.entity_kind === 'attempts') Object.assign(event.payload, {verification_status:'rule_verified',correct:true})
    }
    await run('/sync','PUT',{events:archive,blobs:{}})
    const prior = await run<Workbench>('/'+restored,'GET')
    const fresh = await run<Workbench>('/'+restored,'PATCH',{restart_batch:quiz.draft!.batch_token})
    return { prior:prior.questions[0], result:prior.result!, fresh:fresh.questions }
  })
  expect(state.prior.prompt).toBe('旧原文判断')
  expect(state.result.attempts[0]).toMatchObject({verification_status:'unverified',correct:null})
  expect(state.result.summary.evidence).toEqual({})
  expect(state.result.summary.mistakes).toEqual({})
  expect(state.fresh).toHaveLength(1)
  expect(state.fresh[0].id).toMatch(/:recall$/)
})
