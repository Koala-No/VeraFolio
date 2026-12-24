import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'
import { unzipSync } from 'fflate'
import { exam, review } from './retrieval-cases'

const revision = 'daee97ff6b4ee78448b703549aa045e7b374d894'
type Query = { group: string; query: string; target: number }

function examSet(path: string) {
  const archive = readFileSync(path)
  expect(createHash('sha256').update(archive).digest('hex')).toBe('34e6dec5b90c7b57457e8a72a26aeef54e9fd17eea319ba652cfef7cc4c0dead')
  const stems = new Map<string,string>()
  const files = unzipSync(archive, {filter: f => f.name.startsWith('DeepTutor-v2/DS/')})
  for (const year of [2009, 2014, 2020, 2024]) {
    for (let i = 1; i <= 40; i++) {
      const file = files['DeepTutor-v2/DS/DS-' + year + '/q' + String(i).padStart(3, '0') + '.md']
      const stem = /^## 题目\s+([\s\S]+?)^## /m.exec(new TextDecoder('utf-8', {fatal:true}).decode(file))
      if (!stem) throw new Error('Missing question ' + year + '/' + i)
      stems.set(year + '/' + i, stem[1].trim().replace(/\s+/g,' '))
    }
  }
  const ids = [...stems.keys()]
  const queries = exam.map(([id, query]) => ({group:'exam', query, target:ids.indexOf(id)+1}))
  return { pages:[...stems.values()], queries }
}

test('compare offline retrieval using the public LocalVault search path', async ({ browser, baseURL }, info) => {
  const bank = process.env.VERAFOLIO_BANK
  test.skip(!bank, 'Set VERAFOLIO_BANK to the 11408 v2 ZIP path or "review" for only the reconstructed corpus')
  test.setTimeout(120000)
  const reference = execFileSync('git', ['archive','--format=zip',revision,'web/src','verafolio/chat.json','verafolio/anki.sql'],
    {cwd:'..', maxBuffer:8 * 1024 ** 2})
  for (const [name, data] of Object.entries(unzipSync(reference))) {
    if (name.endsWith('/')) continue
    const file = info.outputPath('baseline', name)
    mkdirSync(dirname(file), {recursive:true})
    writeFileSync(file, data)
  }
  const baseline = '/' + relative(process.cwd(), info.outputPath('baseline/web/src/localVault.ts')).replaceAll('\\','/')
  const cases: Query[] = review.flatMap(([,literal,spoken], i) => [
    {group:'literal', query:literal, target:i+1}, {group:'spoken', query:spoken, target:i+1},
  ])
  const sets = [{pages:review.map(row=>row[0] as string), queries:cases}]
  if (bank !== 'review') sets.push(examSet(bank!))
  const metrics = []
  for (const [name, path, pack] of [['v0.3.1',baseline,''], ['local','/src/localVault.ts',''], ['11408','/src/localVault.ts','11408']]) {
    const page = await browser.newPage()
    await page.route('**/*', route => route.request().url().startsWith(baseURL! + '/') ? route.continue() : route.abort())
    await page.route('**/check', route => route.fulfill({contentType:'text/html',body:'<!doctype html><title>Retrieval</title>'}))
    await page.goto(baseURL + '/check')
    const results = await page.evaluate(async ({path, pack, sets}) => {
      const { localRequest } = await import(path) as typeof import('../src/localVault')
      const rows = []
      for (const { pages, queries } of sets) {
        const {id} = await localRequest<{id:string}>('', 'POST', {
          subject:'408', chapter:'复习', domain:{pack, preset:'', skills:[]},
        })
        const doc = await localRequest<{page_count:number}>('/'+id+'/documents','POST',{name:'材料', text:pages.join('\n\n')})
        if (doc.page_count !== pages.length) throw new Error('Page count changed')
        for (const item of queries) {
          const start = performance.now()
          const hits = await localRequest<{page:number}[]>('/'+id+'/search','POST',{query:item.query})
          const ms = performance.now()-start
          const pages = hits.map(hit=>hit.page)
          rows.push({...item, pages, rank:pages.indexOf(item.target)+1, ms})
        }
      }
      return rows
    },{path, pack, sets})
    await page.close()
    writeFileSync(info.outputPath(name+'.json'), JSON.stringify(results,null,2))
    for (const group of new Set(results.map(r=>r.group))) {
      const items = results.filter(r=>r.group===group)
      const latency = items.map(r=>r.ms).sort((a,b)=>a-b)
      const n = items.length
      metrics.push({name,group,n,hit1:items.filter(r=>r.rank===1).length,hit5:items.filter(r=>r.rank>0).length,
        mrr:(items.reduce((sum,r)=>sum+(r.rank ? 1/r.rank : 0),0)/n).toFixed(3), empty:items.filter(r=>!r.pages.length).length,
        p50:latency[Math.ceil(.5*n)-1].toFixed(1),p95:latency[Math.ceil(.95*n)-1].toFixed(1)})
    }
  }
  console.table(metrics)
  writeFileSync(info.outputPath('metrics.json'), JSON.stringify(metrics,null,2))
})
