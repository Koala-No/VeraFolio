import { pick } from './nav'
import {test,expect} from '@playwright/test'
import {openPane,openSettings} from './nav'

for (const en of [false,true]) test('arXiv gets one approved keyword, abstracts remain read-only ' + (en?'en':'zh'),async ({page},info)=>{
  const t=(zh:string,english:string)=>en ? english : zh
  const sent:string[] = []
  await page.route('https://export.arxiv.org/**',route=>{
    const req=route.request()
    expect(req.headers().authorization).toBeUndefined()
    expect(req.headers().referer).toBeUndefined()
    const url=new URL(req.url())
    sent.push(url.search)
    expect(url.pathname).toBe('/api/query')
    expect(url.searchParams.get('search_query')).toBe('all:"ocean waves"')
    expect(url.searchParams.get('sortBy')).toBe('submittedDate')
    expect(url.searchParams.get('sortOrder')).toBe('descending')
    expect(url.searchParams.get('max_results')).toBe('5')
    return route.fulfill({contentType:'application/atom+xml',body:
      '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Wave dynamics</title><published>'+
      new Date().toISOString()+'</published><id>http://arxiv.org/abs/2501.01234v1</id><summary> A   model of waves. </summary></entry>'+
      '<entry><title>Outdated</title><published>2010-01-01T00:00:00Z</published><id>https://arxiv.org/abs/1001.0123</id>'+
      '<summary>Historical.</summary></entry></feed>'})
  })
  await page.goto('/')
  const {id,archive}=await page.evaluate(async()=>{
    const {localRequest:run}=await import('../src/localVault.ts')
    const {id}=await run<{id:string}>('','POST',{subject:'Physics',chapter:'Waves'})
    await run('/'+id+'/documents','POST',{name:'Private',text:'Secret local passage.'})
    return {id,archive:await run('/sync','GET')}
  })
  await page.goto('/space/'+id)
  if (en) {
    await openSettings(page)
    await pick(page.getByLabel('界面语言'), 'en-US')
    await page.getByRole('button',{name:'Close settings'}).click()
  }
  await openPane(page,en?'Insights':'解析与进度')
  await page.getByRole('tab',{name:t('掌握进度','Mastery'),exact:true}).click()
  await page.getByText(t('查阅近期论文','Recent research'),{exact:true}).click()
  const query=page.getByLabel(t('检索词','Search terms'),{exact:true})
  await expect(query).toHaveValue('Waves')
  const review=page.getByRole('button',{name:t('预览检索','Preview search')})
  const send=page.getByRole('button',{name:t('仅检索这一次','Search once')})
  await review.click()
  await expect(send).toBeVisible()
  await query.fill('ocean waves')
  await expect(send).toHaveCount(0)
  await review.click()
  await expect(page.getByText('https://export.arxiv.org/api/query',{exact:true})).toBeVisible()
  expect(sent).toHaveLength(0)
  await send.click()
  const paper=page.getByRole('link',{name:'Wave dynamics'})
  await expect(paper).toHaveAttribute('href','https://arxiv.org/abs/2501.01234v1')
  await expect(page.getByText('A model of waves.')).toBeVisible()
  await expect(page.getByText('Outdated')).toHaveCount(0)
  expect(sent).toHaveLength(1)
  expect(sent[0]).not.toMatch(/Private|Secret|Physics/)
  await paper.evaluate(el=>el.scrollIntoView({block:'center'}))
  await page.screenshot({path:info.outputPath('research.png')})
  expect(await page.evaluate(async()=>{
    const {localRequest:run}=await import('../src/localVault.ts')
    return run('/sync','GET')
  })).toEqual(archive)
  await page.reload()
  await expect(paper).toHaveCount(0)
  expect(sent).toHaveLength(1)
})
