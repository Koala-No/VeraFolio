import { expect, test, type Page } from '@playwright/test'
import type { BatchResult, Workbench } from '../src/api'
import type { StudyPlan } from '../src/planning'
import type { Archive } from '../src/syncVault'
import { pick, openPane, openSettings } from './nav'

const vault = (page:Page) => <T>(suffix:string,method='GET',body?:object)=>page.evaluate(async args=>{
  const {localRequest}=await import('../src/localVault.ts')
  return localRequest<T>(args.suffix,args.method,args.body)
},{suffix,method,body})

test('partial refresh retains questions and reviews on unchanged pages across repeated syncs', async ({page,browser})=>{
  const url = 'https://github.com/owner/ocean'
  let revision = 'a'
  await page.route('https://api.github.com/**',route=>{
    const tree = [{path:'guide.md',type:'blob',sha:revision.repeat(40)}]
    return route.request().url().includes('/trees/') ? route.fulfill({json:{tree,truncated:false}}) :
      route.fulfill({body:'Ocean tides\n\n'+(revision==='a'?'Coral reefs':'Moon phases')})
  })
  await page.goto('/')
  const run = vault(page)
  const root = '/'+(await run<{id:string}>('','POST',{subject:'Earth',chapter:'Ocean'})).id
  const sync = ()=>run(root+'/sources','POST',{url,approved:url})
  const plan = root+'/planning'
  await sync()
  const [doc] = await run<{id:string}[]>(root+'/documents')
  const item = {document_id:doc.id,topic:'Ocean',options:['√','×'],answer:'√',confirm:true}
  await run(root+'/questions','POST',{...item,page:1,prompt:'Tides?'})
  await run(root+'/questions','POST',{...item,page:2,prompt:'Reefs?'})
  const {draft,questions} = await run<Workbench>(root,'PATCH',{study_mode:'direct_test'})
  const sheet = questions.map(q=>q.verification_status==='user_confirmed'?'×':'?').join(',')
  const {feedback} = await run<BatchResult>(root+'/submissions','POST',{...draft,sheet,confirm_submission:true})
  const first = questions.filter((_,i)=>feedback[i]?.citation.page===1)
  const second = questions.filter((_,i)=>feedback[i]?.citation.page===2)
  expect(first).toHaveLength(2)
  expect(second).toHaveLength(2)
  const {categories,mistakes} = await run<StudyPlan>(plan,'PUT',{kind:'category',value:'Geography'})
  expect(mistakes).toHaveLength(2)
  for (const {id} of mistakes) {
    await run(plan,'PUT',{kind:'file',id,value:categories[0].id})
    await run(plan,'PUT',{kind:'review',id,choice:'√',rating:'good'})
    await run(plan,'PUT',{kind:'conquered',id,value:true})
  }
  const {tasks:[task]} = await run<StudyPlan>(plan,'PUT',{kind:'task',value:'Read',date:'2031-03-11'})
  const saved = await run<StudyPlan>(plan,'PUT',{kind:'archived',id:task.id,value:true})
  const retained = {...saved,mistakes:saved.mistakes.filter(m=>m.question.citation.page===1)}
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const copy = vault(peer)
  const original = await run<Archive>('/sync')
  await copy('/sync','PUT',original)
  revision = 'b'
  for (let i=0;i<2;i++) {
    await sync()
    expect(await run(plan)).toEqual(retained)
    expect((await run<Workbench>(root)).questions).toEqual(first)
    await copy('/sync','PUT',await run<Archive>('/sync'))
    await copy('/sync','PUT',original)
    expect(await copy(plan)).toEqual(retained)
    await run('/sync','PUT',await copy<Archive>('/sync'))
  }
  await peer.reload()
  expect(await copy(plan)).toEqual(retained)
  await peer.close()
  const next = await run<Workbench>(root,'PATCH',{quiz_document:doc.id})
  expect(next.questions).toHaveLength(3)
  expect(next.questions).toEqual(expect.arrayContaining(first))
  for (const old of second) {
    expect(next.questions).not.toContainEqual(old)
    expect(next.questions.map(q=>q.id)).not.toContain(old.id)
  }
})

test('folder refresh reconciles offline questions by page including temporarily excluded pages', async ({page,browser})=>{
  await page.goto('/')
  const run = vault(page)
  const root = '/'+(await run<{id:string}>('','POST',{subject:'Earth',chapter:'Ocean'})).id
  const refresh = (text:string)=>page.evaluate(async ({root,text})=>{
    const {localRequest} = await import('../src/localVault.ts')
    const file = new File([text],'guide.md')
    const bytes = await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
    const hash = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    const entries = [{path:file.name,hash}]
    const {changes} = await localRequest<{changes:object[]}>(root+'/folder','POST',{entries})
    return localRequest<{id:string}>(root+'/documents/stream','POST',{file,stage:async()=>{},link:changes[0]})
  },{root,text})
  const doc = await refresh('Ocean tides\n\nCoral reefs')
  const path = root+'/documents/'+doc.id
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const copy = vault(peer)
  await copy('/sync','PUT',await run<Archive>('/sync'))
  const item = {document_id:doc.id,topic:'Ocean',options:['√','×'],answer:'√',confirm:true}
  await copy(root+'/questions','POST',{...item,page:1,prompt:'Tides?'})
  await copy(root+'/questions','POST',{...item,page:2,prompt:'Reefs?'})
  await run(path,'PATCH',{excluded_pages:[1,2]})
  await refresh('Ocean tides\n\nMoon phases')
  for (let i=0;i<2;i++) {
    await run('/sync','PUT',await copy<Archive>('/sync'))
    await copy('/sync','PUT',await run<Archive>('/sync'))
  }
  await expect(copy(path+'/pages/1')).rejects.toThrow(/排除/)
  await expect(copy(path+'/pages/2')).rejects.toThrow(/排除/)
  await openSettings(peer)
  await pick(peer.getByLabel('模型输出语言'), 'en-US')
  await pick(peer.getByLabel('界面语言'), 'en-US')
  await peer.keyboard.press('Escape')
  const restored = await Promise.all([run,copy].map(async device=>{
    await device(path,'PATCH',{excluded_pages:[]})
    const {draft,questions} = await device<Workbench>(root,'PATCH',{quiz_document:doc.id})
    const sheet = questions.map(()=>'√').join(',')
    const result = await device<BatchResult>(root+'/submissions','POST',{...draft,sheet,confirm_submission:true})
    const i = result.feedback.findIndex(f=>f?.citation.page===2)
    expect(result.feedback[i]?.citation).toMatchObject({document_id:doc.id,page_text:'Moon phases',passage:'Moon phases'})
    const {practice} = await device<Workbench>(root,'PATCH',{practice:result.attempts[i].topic,round_token:draft!.batch_token})
    const {practice:retest} = await device<Workbench>(root,'PATCH',{practice_token:practice!.batch_token,response:'√'})
    expect(retest!.id).not.toBe(questions[i].id)
    return {question:questions[i],grade:result.feedback[i],retest:{id:retest!.id,prompt:retest!.prompt,grade:retest!.feedback}}
  }))
  await run('/sync','PUT',await copy<Archive>('/sync'))
  await copy('/sync','PUT',await run<Archive>('/sync'))
  for (const device of [run,copy]) {
    const {result} = await device<Workbench>(root)
    expect(result!.previous).toHaveLength(3)
    expect(result!.attempts).toHaveLength(3)
    expect(result!.retests.map(r=>r.attempt.question_id)).toEqual(restored.map(r=>r.retest.id))
  }
  const generate_quiz = {chapters:['Ocean'],topics:['Ocean'],count:2,output_language:'zh-CN'}
  const generated = await copy<Workbench>(root,'PATCH',{generate_quiz})
  const direct = await run<Workbench>(root,'PATCH',{quiz_document:doc.id})
  for (const {questions} of [generated,direct]) {
    expect(questions.map(q=>q.prompt)).toContain('Tides?')
    expect(questions.map(q=>q.prompt)).not.toContain('Reefs?')
  }
  expect(direct.questions).toHaveLength(3)
  expect(restored[0]).toEqual(restored[1])
  expect(direct.questions).toContainEqual(restored[0].question)
  await peer.close()
})

test('linked documentation sync requires consent and persists content by source', async ({page}) => {
  const url = 'https://docs.example/guide/'
  let updated = false
  let calls = 0
  await page.route(url+'**', route => {
    calls++
    return route.fulfill({ contentType:'text/html', body: route.request().url() === url ?
      '<p>Lake <a href="flora.html">Plants</a></p>' : '<p>' + (updated ? 'New petals' : 'Yellow petals') + '</p>' })
  })
  await page.goto('/')
  await openPane(page, '资料与目录')
  const panel = page.getByTitle('关联公开资料',{exact:true})
  await expect(panel).toHaveAccessibleName('关联公开资料')
  await panel.click({timeout:3000})
  const field = page.getByLabel('仓库或文档站地址')
  await field.fill('https://docs.example/%252e%252e/no')
  const add = page.getByRole('button',{name:'允许每天同步'})
  await expect(add).toBeDisabled()
  await field.fill(url)
  await expect(add).toBeEnabled()
  expect(calls).toBe(0)
  await add.click()
  await expect(page.getByText('已关联 2 份资料')).toBeVisible({timeout:4000})
  expect(calls).toBe(2)
  await page.getByText('已关联 2 份资料').evaluate(el=>el.scrollIntoView({block:'center'}))
  await page.screenshot({path:test.info().outputPath('sources.png')})
  await page.reload()
  await openPane(page,'资料与目录')
  await panel.click()
  await expect(page.getByText('已关联 2 份资料')).toBeVisible()
  expect(calls).toBe(2)
  await page.getByRole('button',{name:/guide\/index\.html/}).click()
  await page.getByRole('button',{name:'删除资料',exact:true}).click()
  await page.getByRole('button',{name:'永久删除资料'}).click()
  await expect(page.getByText('已关联 1 份资料')).toBeVisible()
  updated = true
  await page.getByRole('button',{name:'立即更新'}).click()
  await expect.poll(() => calls).toBe(4)
  await expect(page.getByRole('button',{name:'立即更新'})).toBeEnabled()
  await expect(page.getByText('已关联 1 份资料')).toBeVisible()
  await expect(page.getByRole('button',{name:/guide\/index\.html/})).toHaveCount(0)
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.getByRole('button',{name:'Close settings'}).click()
  await openPane(page,'Sources')
  const count = page.getByText('Linked documents · 1')
  await expect(count).toBeVisible()
  const links = page.getByTitle('Link public sources',{exact:true})
  await links.evaluate(el=>el.scrollIntoView({block:'start'}))
  await page.screenshot({path:test.info().outputPath('sources-en.png')})
  await page.getByRole('button',{name:'Unlink',exact:true}).click()
  await expect(count).not.toBeVisible()
  await links.press('Enter')
  await page.getByRole('button',{name:'Search materials'}).click()
  await page.getByLabel('Search sources').fill('New petals')
  await page.getByRole('button',{name:'Search',exact:true}).click()
  await expect(page.getByRole('region',{name:'Source citation'}).first()).toContainText('New petals')
})

test('LocalVault links only approved GitHub trees, commits a recoverable index and keeps permission device-local', async ({page,browser})=>{
  const calls:string[] = []
  let sha='a'.repeat(40)
  let path='guide/sea.md'
  let text='Marine life\n\nCoral reefs'
  let truncated=false
  await page.route('https://api.github.com/**',route=>{
    const req=route.request()
    expect(req.headers().authorization).toBeUndefined()
    expect(req.headers().referer).toBeUndefined()
    const url=new URL(req.url())
    calls.push(url.pathname)
    return url.pathname.includes('/trees/') ? route.fulfill({json:{truncated,tree:[{type:'blob',path,sha}]}}) :
      route.fulfill({body:text})
  })
  await page.goto('/')
  const root=await page.evaluate(async()=>{
    const {localRequest}=await import('../src/localVault.ts')
    const {id}=await localRequest<{id:string}>('','POST',{subject:'Earth',chapter:'Oceans'})
    return '/'+id
  })
  const url='https://github.com/books/intro'
  const run = vault(page)
  type Link=import('../src/sources').LinkedSource
  const sync=()=>run<Link>(root+'/sources','POST',{url,approved:url})
  await expect(run(root+'/sources','POST',{url})).rejects.toThrow(/授权|approve/i)
  for(const bad of ['https://user:secret@github.com/x/y','https://127.0.0.1/','https://docs.example/%252e%252e/no',
    'https://docs.example/a?password=secret','https://github.com/x/%2e%2e']) {
    const error=await run(root+'/sources','POST',{url:bad,approved:bad}).then(()=>'',e=>e.message)
    expect(error).toBeTruthy()
    expect(error).not.toContain('secret')
  }
  await expect(run('/00000000-0000-4000-8000-000000000012/sources','POST',{url,approved:url})).rejects.toThrow()
  expect(calls).toHaveLength(0)
  const first=await sync()
  expect(first).toMatchObject({url,count:1,failed:false,pending_index_rebuild:false})
  expect(Date.parse(first.due)-Date.now()).toBeGreaterThan(23*3600000)
  expect(calls).toHaveLength(2)
  const [doc]=await run<{id:string;name:string}[]>(root+'/documents')
  expect(doc.name).toBe(path)
  const docPath=root+'/documents/'+doc.id
  await run(docPath,'PATCH',{excluded_pages:[1]})
  const snap=await run<import('../src/syncVault').Archive>('/sync')
  expect(JSON.stringify(snap)).not.toContain(url)
  expect((await sync()).id).toBe(first.id)
  expect(calls).toHaveLength(3)
  expect(await run('/sync')).toEqual(snap)
  path='../private/secret.md'
  await expect(sync()).rejects.toThrow(/公开|public/i)
  path='guide/sea.md'
  truncated=true
  await expect(sync()).rejects.toThrow(/公开|public/i)
  truncated=false
  sha='b'.repeat(40)
  text='Bad\0text'
  await expect(sync()).rejects.toThrow(/公开|public/i)
  expect((await run<Link[]>(root+'/sources'))[0].pending_index_rebuild).toBe(true)
  expect((await run<{page_text:string}>(docPath+'/pages/2')).page_text).toBe('Coral reefs')
  text='Marine life\n\nTidal pools'
  await page.reload()
  await expect.poll(async()=>(await run<Link[]>(root+'/sources'))[0].pending_index_rebuild).toBe(false)
  expect((await run<{page_text:string}>(docPath+'/pages/2')).page_text).toBe('Tidal pools')
  await expect(run(docPath+'/pages/1')).rejects.toThrow(/排除/)
  const other=await browser.newPage()
  await other.goto(page.url())
  const copy=await other.evaluate(async({archive,root})=>{
    const {localRequest}=await import('../src/localVault.ts')
    await localRequest('/sync','PUT',archive)
    return [await localRequest(root+'/sources','GET'),await localRequest(root+'/documents','GET')]
  },{archive:await run<import('../src/syncVault').Archive>('/sync'),root})
  expect(copy[0]).toEqual([])
  expect(copy[1]).toEqual([expect.objectContaining({id:doc.id,excluded_pages:[1]})])
  await other.close()
  await run(root,'DELETE')
  expect(JSON.stringify(await run('/sync'))).not.toContain('Tidal pools')
})

test('a deleted linked file stays removed when siblings change and its path reappears', async ({page})=>{
  const files = new Map([['ocean.md','a']])
  const downloads:string[] = []
  await page.route('https://api.github.com/**',route=>{
    const path = new URL(route.request().url()).pathname
    if (path.includes('/trees/')) {
      const tree = [...files].map(([path,sha])=>({type:'blob',path,sha:sha.repeat(40)}))
      return route.fulfill({json:{tree,truncated:false}})
    }
    const key = path.slice(-1)
    downloads.push(key)
    return route.fulfill({body:key==='a'?'Whales':key==='b'?'Seals':'Coral'})
  })
  await page.goto('/')
  const run = vault(page)
  const root = '/'+(await run<{id:string}>('','POST',{subject:'Earth',chapter:'Oceans'})).id
  const url = 'https://github.com/owner/library'
  const sync = ()=>run<import('../src/sources').LinkedSource>(root+'/sources','POST',{url,approved:url})
  const docs = ()=>run<{id:string;name:string}[]>(root+'/documents')
  expect((await sync()).count).toBe(1)
  await run(root+'/documents/'+(await docs())[0].id,'DELETE')
  expect(await run(root+'/sources')).toEqual([expect.objectContaining({count:0})])
  files.set('reef.md','c')
  expect((await sync()).count).toBe(1)
  const [survivor] = await docs()
  expect(survivor.name).toBe('reef.md')
  files.delete('ocean.md')
  expect((await sync()).count).toBe(1)
  await page.reload()
  files.set('ocean.md','b')
  expect(await sync()).toMatchObject({count:1,pending_index_rebuild:false})
  expect(await docs()).toEqual([survivor])
  expect(await run(root+'/search','POST',{query:'Coral'})).toEqual([expect.objectContaining({document_id:survivor.id})])
  expect(downloads).toEqual(['a','c'])
})

test('daily updates refresh eligible pages, and unlinking during fetch cannot reattach a source', async ({page})=>{
  const url='https://docs.example/guide/'
  let calls=0
  let resume:()=>void
  const wait=new Promise<void>(resolve=>{resume=resolve})
  await page.route(url,async route=>{
    calls++
    if(calls===3) await wait
    return route.fulfill({body:'<p>Revision '+calls+'</p>',contentType:'text/html'})
  })
  await page.clock.install()
  await page.goto('/')
  const link=await page.evaluate(async url=>{
    const {localRequest}=await import('../src/localVault.ts')
    const {id}=await localRequest<{id:string}>('','POST',{subject:'Earth',chapter:'Climate'})
    const {id:key}=await localRequest<{id:string}>('/'+id+'/sources','POST',{url,approved:url})
    return {key,root:'/'+id}
  },url)
  await page.clock.fastForward('23:59:00')
  const waiting = await page.evaluate(async ()=>{
    const {localRequest}=await import('../src/localVault.ts')
    return localRequest('/sources/due','GET',{startup:false})
  })
  expect(waiting).toEqual([])
  expect(calls).toBe(1)
  await page.clock.fastForward('00:02:00')
  await expect.poll(()=>calls).toBe(2)
  const read=()=>page.evaluate(async root=>{
    const {localRequest}=await import('../src/localVault.ts')
    const [doc]=await localRequest<{id:string}[]>(root+'/documents','GET')
    return (await localRequest<{page_text:string}>(root+'/documents/'+doc.id+'/pages/1','GET')).page_text
  },link.root)
  await expect.poll(read).toBe('Revision 2')
  const update=page.evaluate(async({url,root})=>{
    const {localRequest}=await import('../src/localVault.ts')
    return localRequest(root+'/sources','POST',{url,approved:url}).then(()=>true,()=>false)
  },{url,root:link.root})
  await expect.poll(()=>calls).toBe(3)
  await page.evaluate(async({root,key})=>{
    const {localRequest}=await import('../src/localVault.ts')
    await localRequest(root+'/sources/'+key,'DELETE')
  },link)
  resume!()
  expect(await update).toBe(false)
  expect(await read()).toBe('Revision 2')
  await page.reload()
  await page.clock.fastForward(25*3600000)
  await page.waitForLoadState('networkidle')
  expect(calls).toBe(3)
})
