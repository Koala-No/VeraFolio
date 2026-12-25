import { pick, openStudyTool, openSettings } from './nav'
import { readFile } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import type { StudyPlan } from '../src/planning'
import type { Archive } from '../src/syncVault'
import type { BatchResult, Workbench } from '../src/api'

const demo = '/00000000-0000-4000-8000-000000000408'
const vault = (page:Page) => <T = StudyPlan>(path:string, method = 'GET', body?:object):Promise<T> =>
  page.evaluate(async ({src,path,method,body}) => (await import(src)).localRequest(path,method,body),
    {src:'/src/localVault.ts',path,method,body})

async function seed(page:Page, sheet = 'B,B,D,C,B') {
  await page.clock.setFixedTime(new Date('2031-03-09T01:30:00-05:00'))
  await page.goto('/')
  await expect(page.getByRole('banner')).toContainText('408')
  const run = vault(page)
  const {draft} = await run<{draft:{batch_token:string}}>(demo,'PATCH',{study_mode:'direct_test'})
  await run(demo+'/submissions','POST',{...draft,sheet,confirm_submission:true})
  return draft
}

test.use({timezoneId:'America/New_York'})
test('spacing replays each retry in order and guards same-session successes across reload', async ({page}) => {
  await seed(page)
  const run = vault(page), path = demo+'/planning'
  const prior = await run(demo)
  const [mistake] = (await run(path)).mistakes
  expect(mistake.due).toBe(Date.parse('2031-03-10T00:00:00-04:00'))
  const start = Date.parse('2031-03-10T08:00:00-04:00')
  const minute = 60_000, day = minute * 1440
  async function rate(elapsed:number, rating:string, choice='A') {
    await page.clock.setFixedTime(start + elapsed)
    const {mistakes} = await run(path,'PUT',{kind:'review',id:mistake.id,choice,rating})
    return mistakes[0].due
  }
  expect(await rate(0,'good')).toBe(start + 3*day)
  expect(await rate(360*minute - 1,'easy')).toBe(start + 3*day)
  expect(await rate(360*minute,'good')).toBe(start + 360*minute + 7.5*day)
  expect(await rate(361*minute,'good','C')).toBe(start + 371*minute)
  expect(await rate(365*minute,'easy')).toBe(start + 371*minute)
  expect(await rate(366*minute,'hard')).toBe(start + 366*minute + day)
  expect(await rate(400*minute,'good')).toBe(start + 366*minute + day)
  expect(await rate(day,'easy')).toBe(start + day + 3.9*day)
  await page.reload()
  const [retry] = (await run(path)).mistakes
  expect(retry.history.map(r => r.rating)).toEqual(['good','easy','good','again','easy','hard','good','easy'])
  expect(retry.conquered).toBe(false)
  expect(retry.due).toBe(start + day + 3.9*day)
  expect(await run(demo)).toEqual(prior)
})

test('a correct answer when due advances past rapid repeats of a miss', async ({page}) => {
  await seed(page)
  const run = vault(page), path = demo+'/planning'
  const [{id}] = (await run(path)).mistakes
  const start = Date.parse('2031-03-10T08:00:00-04:00')
  for (const minute of [0,4,8,10]) {
    const now = start + minute*60_000
    await page.clock.setFixedTime(now)
    const {mistakes:[{due,history}]} = await run(path,'PUT',
      {kind:'review',id,choice:minute===10?'A':'B',rating:'good'})
    if (minute < 10) expect(due).toBe(start + 600_000)
    else {
      expect(due).toBeGreaterThan(now)
      expect(history).toHaveLength(4)
      expect(history.at(-1)!.guarded).toBe(false)
    }
  }
})

test('divergent edits converge by field, including reviews and archives, without granting mastery', async ({page,browser}) => {
  const draft = await seed(page)
  const peer = await browser.newPage({timezoneId:'Asia/Shanghai'})
  await peer.clock.setFixedTime(new Date('2031-03-09T15:00:00+08:00'))
  await peer.goto(page.url())
  const a = vault(page), b = vault(peer), path = demo+'/planning'
  const before = await a(demo)
  const {categories,mistakes} = await a(path,'PUT',{kind:'category',value:'Basics'})
  const id = mistakes[0].id
  const category = categories[0].id
  const {tasks:[task]} = await a(path,'PUT',{kind:'task',value:'Read',date:'2031-03-11'})
  await b('/sync','PUT',await a('/sync'))
  expect((await b(path)).mistakes).toEqual(mistakes)
  await a(path,'PUT',{kind:'file',id,value:category})
  await a(path,'PUT',{kind:'lane',id:task.id,value:'doing'})
  await a(path,'PUT',{kind:'review',id,choice:'A',rating:'good'})
  await b(path,'PUT',{kind:'review',id,choice:'B',rating:'hard'})
  await b(path,'PUT',{kind:'conquered',id,value:true})
  await b(path,'PUT',{kind:'archived',id:task.id,value:true})
  await b(path,'PUT',{kind:'task',id:task.id,value:'Read notes',date:'2031-03-12'})
  const left = await a('/sync'), right = await b('/sync')
  await a('/sync','PUT',right)
  await b('/sync','PUT',left)
  await b('/sync','PUT',left)
  await peer.reload()
  const merged = await a(path)
  expect(await b(path)).toEqual(merged)
  expect(merged.tasks).toEqual([{...task,title:'Read notes',date:'2031-03-12',lane:'doing',archived:true}])
  expect(merged.mistakes[0]).toMatchObject({id,category,conquered:true})
  expect(merged.mistakes[0].history).toHaveLength(2)
  expect(await a(demo)).toEqual(before)
  await a(path,'PUT',{kind:'removeCategory',id:category})
  expect((await a(path)).mistakes[0].category).toBe('')
  const dispute = {question_id:mistakes[0].question.id,batch_token:draft.batch_token}
  await a(demo,'PATCH',{...dispute,disputed:true})
  expect((await a(path)).mistakes).toEqual([])
  await expect(a(path,'PUT',{kind:'review',id,choice:'A',rating:'good'})).rejects.toThrow()
  await a(demo,'PATCH',{...dispute,disputed:false,corrected_answer:'B'})
  expect((await a(path)).mistakes).toEqual([])
  await a(demo+'/history','DELETE',{confirm:true})
  await b('/sync','PUT',await a('/sync'))
  await b('/sync','PUT',left)
  expect(await b(path)).toEqual({tasks:merged.tasks,mistakes:[],categories:[]})
  await b(demo,'DELETE')
  await b('/sync','PUT',right)
  await expect(b(path)).rejects.toThrow()
  await peer.close()
})

for (const purge of [false,true]) test(purge ? 'an offline history purge leaves the other device’s mistake intact' :
  'merging independent mistakes keeps one editable status per question and both reviews', async ({page,browser}) => {
  const peer = await browser.newPage()
  await seed(page)
  await seed(peer)
  const a = vault(page), b = vault(peer), path = demo+'/planning'
  for (const [device,run,hour] of [[page,a,8],[peer,b,9]] as const) {
    await device.clock.setFixedTime(new Date('2031-03-10T0'+hour+':00:00-04:00'))
    const {categories,mistakes:[{id}]} = await run(path,'PUT',{kind:'category',value:'Group '+hour})
    await run(path,'PUT',{kind:'file',id,value:categories[0].id})
    await run(path,'PUT',{kind:'review',id,choice:'A',rating:'good'})
    await run(path,'PUT',{kind:'conquered',id,value:true})
  }
  const original = await a(path)
  if (purge) await b(demo+'/history','DELETE',{confirm:true})
  const left = await a<Archive>('/sync'), right = await b<Archive>('/sync')
  await a('/sync','PUT',right)
  await b('/sync','PUT',left)
  const merged = await a(path)
  expect(merged).toEqual(await b(path))
  expect(merged.mistakes).toHaveLength(1)
  if (purge) {
    expect(merged.mistakes).toEqual(original.mistakes)
    await peer.close()
    return
  }
  const [{id,history}] = merged.mistakes
  expect(history).toHaveLength(2)
  expect(merged.mistakes[0]).toMatchObject({conquered:true,category:merged.categories.find(c=>c.title==='Group 9')!.id})
  await a(path,'PUT',{kind:'conquered',id,value:false})
  await a(path,'PUT',{kind:'file',id,value:''})
  expect((await a(path)).mistakes[0]).toMatchObject({conquered:false,category:'',history})
  await b('/sync','PUT',await a('/sync'))
  await b('/sync','PUT',right)
  await peer.reload()
  expect(await b(path)).toEqual(await a(path))
  await peer.close()
})

test('an imported task needs a date after merging with existing fields', async ({page,browser}) => {
  await page.goto('/')
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const a = vault(page), b = vault(peer), path = demo+'/planning'
  const {tasks:[task]} = await a(path,'PUT',{kind:'task',value:'Read',date:'2031-03-11'})
  const initial = await b(path,'PUT',{kind:'task',value:'Draw',date:'2031-03-12'})
  const saved = await a<Archive>('/sync')
  const events = saved.events.filter(e=>e.entity_id!=='date:'+task.id)
  await expect(b('/sync','PUT',{...saved,events})).rejects.toThrow(/date/)
  expect(await b(path)).toEqual(initial)
  await b('/sync','PUT',saved)
  await a(path,'PUT',{kind:'task',id:task.id,value:'Read again',date:task.date})
  const updated = await a<Archive>('/sync')
  const delta = updated.events.filter(e=>!saved.events.some(old=>old.event_id===e.event_id))
  expect(delta.map(e=>e.entity_id)).toEqual(['task:'+task.id])
  await b('/sync','PUT',{events:delta,blobs:{}})
  expect((await b(path)).tasks).toContainEqual({...task,title:'Read again'})
  await peer.close()
})

test('narrowing the chapter scope hides mistakes and refuses retries until the chapter returns', async ({page}) => {
  await page.goto('/')
  const run = vault(page)
  const {id} = await run<{id:string}>('','POST',{subject:'Ocean',chapter:'Tides'})
  const base = '/'+id, path = base+'/planning'
  await run(base+'/documents','POST',{name:'Tides',text:'High tide'})
  const doc = await run<{id:string}>(base+'/documents','POST',{name:'Waves',text:'Wave speed'})
  await run(base+'/documents/'+doc.id,'PATCH',{chapter:'Waves',topics:['Speed'],excluded_pages:[]})
  const chapters = (...Ocean:string[])=>run(base,'PATCH',{coverage:{Ocean}})
  await chapters('Tides','Waves')
  await run(base+'/questions','POST',{document_id:doc.id,page:1,topic:'Speed',prompt:'Waves?',options:['√','×'],answer:'√',confirm:true})
  const {draft} = await run<{draft:object}>(base,'PATCH',{study_mode:'direct_test'})
  await run(base+'/submissions','POST',{...draft,sheet:'?,?,×',confirm_submission:true})
  const [mistake] = (await run(path)).mistakes
  const edit = {kind:'review',id:mistake.id,choice:'√',rating:'good'}
  const saved = await run(path,'PUT',edit)
  await chapters('Tides')
  expect((await run(path)).mistakes).toEqual([])
  await expect(run(path,'PUT',edit)).rejects.toThrow(/Unknown mistake/)
  await chapters('Tides','Waves')
  expect(await run(path)).toEqual(saved)
})

test('exclusions and pending papers hide reviews, deleting the source retracts them', async ({page}) => {
  await page.goto('/')
  const run = vault(page)
  const {id} = await run<{id:string}>('','POST',{subject:'Light',chapter:'Color'})
  const base = '/'+id, path = base+'/planning'
  const doc = await run<{id:string}>(base+'/documents','POST',{name:'Sky',text:'Blue sky'})
  await run(base+'/questions','POST',{document_id:doc.id,page:1,topic:'Color',prompt:'Blue?',options:['√','×'],answer:'√',confirm:true})
  const {draft} = await run<{draft:object}>(base,'PATCH',{study_mode:'direct_test'})
  await run(base+'/submissions','POST',{...draft,sheet:'?,×',confirm_submission:true})
  const [mistake] = (await run(path)).mistakes
  const edit = {kind:'review',id:mistake.id,choice:'√',rating:'easy'}
  await run(path,'PUT',edit)
  await expect(run(demo+'/planning','PUT',edit)).rejects.toThrow()
  await run(base,'PATCH',{restart_batch:true})
  expect((await run(path)).mistakes).toEqual([])
  const source = base+'/documents/'+doc.id
  await run(source,'PATCH',{excluded_pages:[1]})
  expect((await run(path)).mistakes).toEqual([])
  await run(source,'PATCH',{excluded_pages:[]})
  expect((await run(path)).mistakes[0].history).toHaveLength(1)
  await run(source,'DELETE')
  expect((await run(path)).mistakes).toEqual([])
  const {events} = await run<{events:{entity_kind:string;op:string}[]}>('/sync')
  expect(events.filter(e => e.entity_kind === 'planning').map(e => e.op)).toEqual(['put','put','delete','delete'])
})

test('restoring one excluded page recovers its submitted reviews on both devices', async ({page,browser}) => {
  await page.goto('/')
  const run = vault(page)
  const base = '/'+(await run<{id:string}>('','POST',{subject:'Science',chapter:'Color'})).id
  const doc = await run<{id:string}>(base+'/documents','POST',{name:'Light',text:'Blue sky\n\nGreen grass'})
  const source = base+'/documents/'+doc.id, plan = base+'/planning'
  const item = {document_id:doc.id,topic:'Color',options:['√','×'],answer:'√',confirm:true}
  await run(base+'/questions','POST',{...item,page:1,prompt:'Sky?'})
  await run(base+'/questions','POST',{...item,page:2,prompt:'Grass?'})
  const {draft,questions} = await run<Workbench>(base,'PATCH',{study_mode:'direct_test'})
  const question_id = questions.find(q=>q.prompt==='Sky?')!.id
  await run(base,'PATCH',{batch_token:draft!.batch_token,question_id,doubt:'Sky note'})
  const sheet = questions.map(q=>q.verification_status==='user_confirmed'?'×':'?').join(',')
  await run(base+'/submissions','POST',{...draft,sheet,confirm_submission:true})
  const {mistakes} = await run(plan)
  expect(mistakes).toHaveLength(2)
  const id = mistakes.find(m=>m.question.citation.page===1)!.id
  const saved = await run(plan,'PUT',{kind:'review',id,choice:'√',rating:'good'})
  const submitted = await run<Workbench>(base)
  await run(source,'PATCH',{excluded_pages:[1]})
  expect((await run(plan)).mistakes.map(m=>m.question.citation.page)).toEqual([2])
  const visible = await run<Workbench>(base)
  expect(visible.result!.feedback.map(f=>f!.citation.page)).toEqual([2,2])
  expect(visible.doubts).toEqual({})
  expect(visible.result!.doubts).toEqual({})
  expect(visible.questions).toHaveLength(2)
  await run(source,'PATCH',{excluded_pages:[]})
  await page.reload()
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const copy = vault(peer)
  const archive = await run<Archive>('/sync')
  await copy('/sync','PUT',archive)
  await copy('/sync','PUT',archive)
  for (const device of [copy,run]) {
    expect(await device(plan)).toEqual(saved)
    expect((await device<Workbench>(base)).result).toEqual(submitted.result)
  }
  await copy(source,'PATCH',{excluded_pages:[1]})
  const retry = await copy<Workbench>(base,'PATCH',{restart_batch:true})
  expect(retry.questions).toEqual(visible.questions)
  expect(retry.draft!.sheet).toBe('')
  await peer.close()
})

async function due(page:Page) {
  await seed(page,'B,A,D,C,B')
  await page.clock.setFixedTime(new Date('2031-03-10T08:00:00-04:00'))
  await page.reload()
  await expect(page.getByRole('button',{name:'开始复习',exact:true})).toBeVisible()
}

test('switching to flashcards keeps only unfinished reviews due', async ({page}) => {
  await due(page)
  const plan = page.getByRole('region',{name:'复习与计划'})
  const start = plan.getByRole('button',{name:'开始复习'})
  const flashcards = async () => {
    await openStudyTool(page, '生成闪卡')
    await expect(page.getByRole('region',{name:'记忆卡组'})).toBeVisible()
    await expect(plan).toBeHidden()
    await page.getByRole('button',{name:'返回学习工具'}).click()
  }
  await start.click()
  await expect(plan).toContainText('空栈')
  await flashcards()
  await expect(plan).toContainText('今日到期 2 题')
  await start.click()
  await plan.getByRole('radio',{name:/^A/}).check()
  await plan.getByRole('button',{name:'记得'}).click()
  await expect(plan).toContainText('回答正确')
  await flashcards()
  await expect(plan).toContainText('今日到期 1 题')
  await start.click()
  await expect(plan).toContainText('循环队列')
  await expect(plan).not.toContainText('空栈')
})

test('mistakes stay active after a correct retry until explicitly conquered', async ({page}) => {
  await due(page)
  const plan = page.getByRole('region',{name:'复习与计划'})
  const button = (name:string) => plan.getByRole('button',{name,exact:true})
  await expect(plan).toContainText('今日到期 2 题')
  await button('开始复习').click()
  await expect(plan).toContainText('空栈')
  await expect(plan).not.toContainText('参考答案')
  await plan.getByRole('radio',{name:/^A/}).check()
  await button('记得').click()
  await expect(plan).toContainText('回答正确')
  await button('下一题').click()
  await expect(plan).toContainText('循环队列')
  await plan.getByRole('radio',{name:/^A/}).check()
  await button('很容易').click()
  await expect(plan).toContainText('回答错误')
  await button('返回错题本').click()
  await expect(plan.getByText('空栈',{exact:false})).toBeVisible()
  await plan.getByText('管理分类').click()
  await plan.getByLabel('新分类').fill('数据结构')
  await button('添加分类').click()
  const stack = plan.getByRole('listitem').filter({hasText:'空栈'})
  await pick(stack.getByRole('combobox'), {label:'数据结构'})
  await pick(plan.getByLabel('筛选分类'), {label:'未分类'})
  await expect(stack).toHaveCount(0)
  await pick(plan.getByLabel('筛选分类'), {label:'数据结构'})
  await stack.getByText('复习记录',{exact:false}).click()
  await expect(stack).toContainText('记得')
  await button('标为已攻克').click()
  await expect(stack).toHaveCount(0)
  await button('已攻克').click()
  await button('恢复复习').click()
  await button('复习中').click()
  await expect(stack).toBeVisible()
})

async function openPlan(page:Page, en=false) {
  await openStudyTool(page, en ? 'Mistakes and plan' : '错题本与计划')
  return page.getByRole('region',{name:en?'Review and planning':'复习与计划'})
}

test('automatic retry translates a correction but preserves identical source text', async({page})=>{
  await page.goto('/')
  const run = vault(page)
  const {id} = await run<{id:string}>('','POST',{subject:'Light',chapter:'Color'})
  const base = '/'+id
  const notice = '已按你更正的答案重新判分，请结合原文核对。'
  await run(base+'/documents','POST',{name:'Sky',text:'Blue sky\n\n'+notice})
  const first = await run<Workbench>(base,'PATCH',{study_mode:'direct_test'})
  const {feedback} = await run<BatchResult>(base+'/submissions','POST',{...first.draft,sheet:'?,?',confirm_submission:true})
  const opposite = (key:string)=>key==='√'?'×':'√'
  const {draft,questions} = await run<Workbench>(base,'PATCH',{restart_batch:true})
  const sheet = [feedback[0]!.answer,opposite(feedback[1]!.answer)].join(',')
  await run(base+'/submissions','POST',{...draft,sheet,confirm_submission:true})
  const item = {batch_token:draft!.batch_token,question_id:questions[0].id}
  await run(base,'PATCH',{...item,disputed:true})
  await run(base,'PATCH',{...item,disputed:false,corrected_answer:opposite(feedback[0]!.answer)})
  await page.goto('/space/'+id)
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  const plan = await openPlan(page,true)
  for (const [i,expected] of ['Regraded with your corrected answer key. Check it against the source.',notice].entries()) {
    await plan.getByRole('listitem').filter({hasText:questions[i].prompt}).getByRole('button',{name:'Retry'}).click()
    await plan.getByRole('radio',{name:/√/}).check()
    await plan.getByRole('button',{name:'Good',exact:true}).click()
    await expect(plan.locator('p').filter({hasText:expected})).toBeVisible({timeout:3000})
    await plan.getByRole('button',{name:'Back to mistakes'}).click()
  }
})

test('manual retry translates the system notice while keeping the entered question intact', async({page})=>{
  await page.goto('/')
  const run = vault(page)
  const {id} = await run<{id:string}>('','POST',{subject:'Light',chapter:'Color'})
  const base = '/'+id
  const doc = await run<{id:string}>(base+'/documents','POST',{name:'Sky',text:'Blue sky'})
  await run(base+'/questions','POST',{document_id:doc.id,page:1,topic:'Color',prompt:'天空是蓝色的吗？',options:['√','×'],answer:'√',confirm:true})
  const {draft} = await run<{draft:object}>(base,'PATCH',{study_mode:'direct_test'})
  await run(base+'/submissions','POST',{...draft,sheet:'?,×',confirm_submission:true})
  await page.goto('/space/'+id)
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  const plan = await openPlan(page,true)
  await plan.getByRole('button',{name:'Retry',exact:true}).click()
  await expect(plan).toContainText('天空是蓝色的吗？')
  await plan.getByRole('radio',{name:/√/}).check()
  await plan.getByRole('button',{name:'Good',exact:true}).click()
  await expect(plan).toContainText('Check the answer against the source you used when entering this question.')
  await expect(plan).not.toContainText('请对照录入时核验的原文。')
})

for (const en of [false,true]) test('board supports keyboard moves and restore '+(en?'en':'zh'),async({page},info)=>{
  await due(page)
  if (en) {
    await page.emulateMedia({colorScheme:'dark'})
    await openSettings(page)
    await pick(page.getByLabel('界面语言'), 'en-US')
    await page.keyboard.press('Escape')
  }
  const plan = await openPlan(page,en)
  const button = (name:string)=>plan.getByRole('button',{name,exact:true})
  const board = button(en?'Board':'看板')
  await page.screenshot({path:info.outputPath('book.png')})
  await board.click()
  await page.context().setOffline(true)
  const title = en?'Trace a circular queue':'手绘循环队列'
  async function add(task:string) {
    await plan.getByLabel(en?'Task title':'任务名称').fill(task)
    await plan.getByLabel(en?'Due date':'截止日期').fill('2031-03-12')
    await button(en?'Add task':'添加任务').click()
    await expect(plan.getByText(task,{exact:true})).toBeVisible()
  }
  await add(title)
  const card = plan.getByRole('group',{name:title})
  await card.press('ArrowRight')
  await expect(plan.getByRole('region',{name:en?'In progress':'进行中'})).toContainText(title)
  await expect(card).toBeFocused()
  await card.press('ArrowRight')
  await expect(plan.getByRole('region',{name:en?'Done':'已完成'})).toContainText(title)
  await card.press('ArrowLeft')
  await expect(plan.getByRole('region',{name:en?'In progress':'进行中'})).toContainText(title)
  await card.press('ArrowLeft')
  await expect(plan.getByRole('region',{name:en?'To do':'待办'})).toContainText(title)
  await card.evaluate(el=>{
    for (const key of ['ArrowRight','ArrowRight']) el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))
  })
  await expect(plan.getByRole('region',{name:en?'Done':'已完成'})).toContainText(title)
  await expect(card).toBeFocused()
  await card.press('ArrowLeft')
  await expect(plan.getByRole('region',{name:en?'In progress':'进行中'})).toContainText(title)
  await card.getByRole('button',{name:en?'Archive':'归档',exact:true}).click()
  const archive = plan.getByText(en?'Archived tasks (1)':'已归档任务 (1)')
  await expect(archive).toBeVisible()
  await add(en?'Check the stack trace':'核对栈的变化')
  await archive.click()
  await expect(button(en?'Restore':'恢复')).toBeVisible()
  await page.screenshot({path:info.outputPath('archive.png')})
  await plan.screenshot({path:info.outputPath('plan.png')})
  expect(await plan.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
  await button(en?'Restore':'恢复').click()
  await expect(plan.getByRole('region',{name:en?'In progress':'进行中'})).toContainText(title)
  await page.context().setOffline(false)
  await page.reload()
  await openPlan(page,en)
  await board.click()
  await expect(plan.getByRole('region',{name:en?'In progress':'进行中'})).toContainText(title)
})

async function sharedTask(page:Page) {
  const peer = await page.context().newPage()
  await peer.goto('/')
  await expect(peer.getByRole('banner')).toContainText('408')
  const other = vault(peer), path = demo+'/planning'
  const {tasks:[task]} = await other(path,'PUT',{kind:'task',value:'核对原文',date:'2031-03-11'})
  await page.goto('/')
  const plan = await openPlan(page)
  return {plan,task,other,path}
}

test('a stale move cannot change the original lane of a task archived in another tab', async ({page})=>{
  const {plan,task,other,path} = await sharedTask(page)
  await plan.getByRole('button',{name:'看板'}).click()
  const card = plan.getByRole('group',{name:task.title})
  await expect(card).toBeVisible()
  await other(path,'PUT',{kind:'archived',id:task.id,value:true})
  await card.press('ArrowRight')
  await expect(plan.getByRole('alert')).toContainText('归档')
  expect((await other(path)).tasks).toEqual([{...task,archived:true}])
  await plan.getByText('已归档任务 (1)').click()
  await plan.getByRole('button',{name:'恢复',exact:true}).click()
  await expect(plan.getByRole('region',{name:'待办'})).toContainText(task.title)
  await expect(card).toBeFocused()
})

test('a changed calendar refreshes for review before the next offline export', async ({page})=>{
  const {plan,task,other,path} = await sharedTask(page)
  await plan.getByRole('button',{name:'日历'}).click()
  await expect(plan.getByText(task.title)).toBeVisible()
  await page.context().setOffline(true)
  await other(path,'PUT',{kind:'task',id:task.id,value:task.title,date:'2031-03-12'})
  const download = plan.getByRole('button',{name:'导出日历'})
  const files:string[] = []
  page.on('download',file=>files.push(file.suggestedFilename()))
  await download.click()
  await expect(plan.getByRole('alert')).toContainText('计划已变化')
  await expect(plan.locator('time[datetime="2031-03-12"]')).toBeVisible()
  expect(files).toEqual([])
  const transfer = page.waitForEvent('download')
  await download.click()
  const calendar = await readFile(await (await transfer).path(),'utf8')
  expect(calendar).toContain('DTSTART;VALUE=DATE:20310312')
  expect(calendar).not.toContain('DTSTART;VALUE=DATE:20310311')
  expect(files).toEqual(['verafolio.ics'])
})

test('offline calendar exports dated tasks and active reviews with stable, folded iCalendar events', async ({page},info)=>{
  await due(page)
  const plan = await openPlan(page)
  const button = (name:string)=>plan.getByRole('button',{name,exact:true})
  await plan.getByRole('listitem').first().getByRole('button',{name:'标为已攻克'}).click()
  await expect(plan.getByRole('listitem')).toHaveCount(1)
  await button('看板').click()
  await page.context().setOffline(true)
  const title = '复习,题;A\\B ' + '计算循环队列长度'.repeat(7)
  await plan.getByLabel('任务名称').fill(title)
  await plan.getByLabel('截止日期').fill('2032-02-29')
  await button('添加任务').click()
  await expect(plan.getByText(title)).toBeVisible()
  await button('日历').click({timeout:3000})
  await expect(plan.getByText(title)).toBeVisible()
  await expect(plan.locator('time[datetime="2032-02-29"]')).toBeVisible()
  await page.screenshot({path:info.outputPath('calendar.png')})
  async function exportCalendar() {
    const download = page.waitForEvent('download')
    await button('导出日历').click()
    const file = await download
    expect(file.suggestedFilename()).toBe('verafolio.ics')
    const raw = await readFile(await file.path(),'utf8')
    expect(raw.endsWith('END:VCALENDAR\r\n')).toBe(true)
    expect(raw.split('\r\n').every(line=>Buffer.byteLength(line)<=75 && !line.includes('\ufffd'))).toBe(true)
    return raw.replaceAll('\r\n ','')
  }
  const calendar = await exportCalendar()
  expect(calendar).toContain('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')
  expect(calendar.match(/BEGIN:VEVENT/g)).toHaveLength(2)
  expect(calendar.match(/DTSTAMP:\d{8}T\d{6}Z/g)).toHaveLength(2)
  expect(calendar).toContain('DTSTART;VALUE=DATE:20320229\r\nDTEND;VALUE=DATE:20320301')
  expect(calendar).toContain('SUMMARY:复习\\,题\\;A\\\\B ' + '计算循环队列长度'.repeat(7))
  expect(calendar).toContain('DTSTART:20310310T040000Z')
  const ids = calendar.match(/^UID:.+$/gm)!
  expect(new Set(ids).size).toBe(2)
  expect((await exportCalendar()).match(/^UID:.+$/gm)).toEqual(ids)
  await button('看板').click()
  await button('归档').click()
  await expect(plan.getByText('已归档任务 (1)')).toBeVisible()
  await button('日历').click()
  expect((await exportCalendar()).match(/BEGIN:VEVENT/g)).toHaveLength(1)
})
