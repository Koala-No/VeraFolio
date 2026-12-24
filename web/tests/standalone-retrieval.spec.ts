import { expect, test } from '@playwright/test'
import { openPane, openSettings } from './nav'

test('LocalVault requires a new embedding preview after switching accounts at the same endpoint', async ({page}) => {
  const sent: string[] = []
  await page.route('https://vectors.example/**', route => {
    const {input} = route.request().postDataJSON()
    if (!input) return route.fulfill({json:{choices:[{message:{content:'OK'}}]}})
    if (input[0] !== 'OK') sent.push(route.request().headers().authorization)
    return route.fulfill({json:{data:input.map((_:string,index:number)=>({index,embedding:[1,2,3]}))}})
  })
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const { configureProvider } = await import('../src/providers.ts')
    const { EmbeddingApproval } = await import('../src/api.ts')
    const {id} = await localRequest<{id:string}>('','POST',{subject:'考研',chapter:'队列'})
    const path = '/' + id
    await localRequest(path+'/documents','POST',{name:'笔记.txt',text:'待核对片段'})
    const setup = (key:string) => configureProvider('https://vectors.example/v1',key,
      {main:'chat',task:'chat',embedding:'sem',backups:[]},[],'课程',true,false)
    const rebuild = (embedding_consent?:InstanceType<typeof EmbeddingApproval>['preview']) =>
      localRequest(path+'/retrieval','POST',{embedding_consent})
    const preview = (error:unknown) => {
      if (!(error instanceof EmbeddingApproval)) throw error
      return error.preview
    }
    await setup('class-a')
    const first = await rebuild().then(()=>{throw new Error('No preview')},preview)
    await setup('class-b')
    const second = await rebuild(first).then(()=>{throw new Error('Stale preview accepted')},preview)
    await rebuild(second)
    return {first,second}
  })
  expect(result.first.revision).not.toBe(result.second.revision)
  expect(result.first.passages).toEqual(['待核对片段'])
  expect(JSON.stringify(result)).not.toContain('class-')
  expect(sent).toEqual(['Bearer class-b'])
})

test('LocalVault retrieves paraphrases without matching filler or excluded text', async ({ page }) => {
  await page.goto('/')
  const hits = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{id:string}>('', 'POST', {subject:'算法',chapter:'图与树'})
    const path = '/' + id
    const text = [
      '广度优先搜索按层次遍历图，常借助队列。',
      '深度优先搜索沿边向前探索，遇到已走过的结点就回溯。',
      '逐层探索周围的顶点。禁止召回这一页。',
      '后进先出是一种存取顺序。',
      '无法用一把锁保护相互依赖的两个操作。',
    ].join('\n\n')
    const doc = await localRequest<{id:string}>(path+'/documents', 'POST', {name:'讲义', text})
    await localRequest(path+'/documents/'+doc.id, 'PATCH', {excluded_pages:[3]})
    async function search(query:string) {
      const citations = await localRequest<{page:number}[]>(path+'/search','POST',{query})
      return citations.map(hit => hit.page)
    }
    const plain = await search('最后加入的先拿出来')
    await localRequest(path+'/domain', 'PUT', {pack:'11408',preset:'',skills:[]})
    return { plain, graph:await search('逐层探索周围的顶点'), backtrack:await search('ＤＦＳ'),
      blank:await search('  \t '), filler:await search('这个是什么意思？'), unknown:await search('北极熊为什么不能飞') }
  })
  expect(hits.plain[0]).toBe(4)
  expect(hits.graph[0]).toBe(1)
  expect(hits.graph).not.toContain(3)
  expect(hits.backtrack[0]).toBe(2)
  expect(hits.blank).toEqual([])
  expect(hits.filler).toEqual([])
  expect(hits.unknown).toEqual([])
})

test('LocalVault ranks lexically related units across reload and excludes pages before ranking', async ({ page }) => {
  await page.goto('/')
  const space = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{id:string}>('', 'POST', { subject:'Geometry', chapter:'Angles' })
    for (const space of [id, '00000000-0000-4000-8000-000000000408']) {
      const path = '/' + space + '/documents'
      const doc = await localRequest<{id:string}>(path, 'POST', { name:'Notes', text:'Alpha Beta\n\nBeta Alpha Secret' })
      await localRequest(path + '/' + doc.id, 'PATCH', { excluded_pages:[2] })
    }
    return '/' + id
  })
  await page.reload()
  const data = await page.evaluate(async space => {
    const { localRequest } = await import('../src/localVault.ts')
    const results = await localRequest(space + '/search', 'POST', { query:'Beta Alpha' })
    const manifest = await localRequest(space + '/retrieval', 'GET')
    return { results, manifest }
  }, space)
  expect(data.results).toEqual([expect.objectContaining({ page:1, passage:'Alpha Beta' })])
  expect(data.manifest).toMatchObject({ count:1, documents:[{ name:'Notes', units:2, parse_status:'ok' }],
    active:{ backend:'sqlite', provider:'local' }, index_health:'ready' })
})

test('standalone settings preview, validate and atomically publish external indexes', async ({ page }) => {
  let broken = true
  const inputs: string[][] = []
  await page.route('https://vectors.example/**', route => {
    const body = route.request().postDataJSON()
    if (!body.input) return route.fulfill({ json:{ choices:[{ message:{ content:'OK' } }] } })
    inputs.push(body.input)
    const embedding = broken && body.input[0] !== 'OK' ? [1] : [1,2,3]
    return route.fulfill({ json:{ data:body.input.map((_:string,index:number) => ({index,embedding})) } })
  })
  await page.goto('/')
  const click = (name:string) => page.getByRole('button', { name, exact:true }).first().click()
  await openPane(page, '资料与目录')
  await click('导入资料')
  await click('粘贴文字')
  await page.getByLabel('资料名称').fill('Notes')
  await page.getByLabel('资料正文').fill('Alpha Beta')
  await click('导入文字')
  await expect(page.getByText('已导入，请核对学习范围。')).toBeVisible()
  await click('设置')
  const panel = page.getByRole('region', {name:'个人设置'})
  await panel.getByText('模型与检索', {exact:true}).click()
  await panel.getByLabel('服务地址').fill('https://vectors.example/v1')
  await panel.getByLabel('主模型').fill('study')
  await panel.getByLabel('任务模型').fill('fast')
  await panel.getByLabel('嵌入模型').fill('semantic')
  await click('检查并保存')
  await expect(panel.getByText('需要重建索引')).toBeVisible()
  await click('重建索引')
  await expect(panel.getByRole('blockquote')).toHaveText('Alpha Beta')
  expect(inputs).toEqual([['OK']])
  const preview = panel.getByRole('region', { name: '外发预览' })
  await expect(preview.getByRole('heading', { name: '外发预览' })).toBeFocused()
  await expect(preview.getByRole('blockquote')).toBeInViewport({ ratio: 1 })
  await expect(preview).toContainText('https://vectors.example/v1')
  await expect(preview).toContainText('semantic')
  await preview.getByRole('button', { name: '取消外发' }).click()
  await expect(preview).toHaveCount(0)
  expect(inputs).toEqual([['OK']])
  await click('重建索引')
  await click('授权并重建')
  await expect(panel.getByRole('alert')).toContainText('旧索引已保留')
  broken = false
  await click('重建索引')
  await click('授权并重建')
  await expect(panel.getByText('索引就绪', {exact:true})).toBeVisible()
  await click('就绪度')
  await expect(panel.getByRole('list',{name:'能力就绪矩阵'})).toContainText('向量检索就绪')
  await click('模型与检索')
  await expect(panel.getByText(/当前索引.*semantic.*3/)).toBeVisible()
  await click('应用检索设置')
  await expect(panel.getByRole('region', { name: '检索索引' }).getByRole('status')).toHaveText('已应用检索设置。')
  await expect(panel.getByText('索引就绪', {exact:true})).toBeVisible()
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await click('关闭设置')
  await openPane(page, '资料与目录')
  await click('搜索资料')
  await page.getByLabel('追问资料').fill('unrelated')
  await click('查原文')
  await click('仅授权本次请求')
  await expect.poll(() => inputs.at(-1)).toEqual(['unrelated'])
})

for (const prefix of ['verafolio','openmind'])
test('LocalVault transmits only approved vectors and purges the ' + prefix + ' collection on deletion', async ({ page }) => {
  const collections: { name:string }[] = []
  const requests: string[] = []
  let point = ''
  await page.route('https://qdrant.example/**', route => {
    const req = route.request()
    requests.push(req.method() + ' ' + new URL(req.url()).pathname)
    expect(req.headers().authorization).toBeUndefined()
    expect(req.headers()['api-key']).toBe('synthetic')
    if (req.postData()) expect(req.postData()).not.toContain('private')
    if (req.method() === 'GET') return route.fulfill({json:{result:{collections}}})
    if (req.method() === 'DELETE') return route.fulfill({json:{result:true}})
    const data = req.postDataJSON()
    if (data.points) {
      expect(data.points[0].vector).toHaveLength(512)
      point = data.points[0].id
      const name = new URL(req.url()).pathname.split('/')[2]
      collections.push({name:name.replace(/^verafolio_/,prefix+'_')})
      return route.fulfill({json:{result:{status:'completed'}}})
    }
    if (data.filter) {
      expect(data.filter.must[1].has_id).toEqual([point])
      return route.fulfill({json:{result:[{id:point,score:0.98}]}})
    }
    return route.fulfill({json:{result:true}})
  })
  await page.goto('/')
  const path = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{id:string}>('', 'POST', {subject:'Art', chapter:'Water'})
    return '/' + id
  })
  await page.evaluate(async path => {
    const { localRequest } = await import('../src/localVault.ts')
    await localRequest(path + '/documents', 'POST', { name:'private',text:'private text' })
    await localRequest(path + '/retrieval','PUT',{backend:'qdrant',provider:'local',address:'https://qdrant.example',secret:'synthetic'})
  },path)
  expect(requests).toEqual(['GET /collections'])
  const hits = await page.evaluate(async path => {
    const { localRequest } = await import('../src/localVault.ts')
    const { EmbeddingApproval } = await import('../src/api.ts')
    async function approved(route:string, body:object) {
      try { await localRequest(route,'POST',body) }
      catch (error) {
        if (!(error instanceof EmbeddingApproval)) throw error
        return localRequest(route,'POST',{...body,embedding_consent:error.preview})
      }
      throw new Error('No preview')
    }
    await approved(path+'/retrieval',{})
    const hits = await approved(path+'/search',{query:'unrelated'})
    return hits
  },path)
  expect(hits).toEqual([expect.objectContaining({ passage:'private text' })])
  expect(requests).toContainEqual(expect.stringMatching(/^PUT \/collections\/verafolio_/))
  expect(requests).toContain('POST /collections/' + collections[0].name + '/points/search')
  const remove = () => page.evaluate(async path => {
    const { localRequest } = await import('../src/localVault.ts')
    await localRequest(path, 'DELETE')
  }, path)
  collections.push({name:collections[0].name.replace(prefix, prefix === 'verafolio' ? 'openmind' : 'verafolio')})
  await expect(remove()).rejects.toThrow('Conflicting Qdrant collections')
  expect(requests.filter(route => route.startsWith('DELETE'))).toEqual([])
  collections.pop()
  await remove()
  expect(requests.at(-1)).toBe('DELETE /collections/' + collections[0].name)
})

for (const [status, query] of [
  ['empty', '有多少份文件？'],
  ['scan', '我上传过 scan.png 吗？'],
  ['excluded', '请列一下已上传的文件。'],
  ['readable', 'How many files did I upload?'],
]) {
  test('file inventory uses only the confirmed manifest with ' + status + ' sources', async ({ page }) => {
    const calls: { messages: { content: string }[] }[] = []
    await page.route('https://tutor.example/**', route => {
      const body = route.request().postDataJSON()
      if (body.messages[0].content !== 'Reply OK') calls.push(body)
      return route.fulfill({ json: { choices: [{ message: { content: 'Received' } }] } })
    })
    await page.goto('/')
    await openSettings(page)
    const settings = page.getByRole('region', { name: '个人设置' })
    await settings.getByText('模型与检索', { exact: true }).click()
    await settings.getByLabel('服务地址').fill('https://tutor.example/v1')
    await settings.getByLabel('主模型').fill('study')
    await settings.getByLabel('任务模型').fill('study')
    await settings.getByRole('button', { name: '检查并保存' }).click()
    await expect(settings.getByRole('status')).toHaveText('连接成功，已保存。')
    const id = await page.evaluate(async status => {
      const { localRequest } = await import('../src/localVault.ts')
      const { id } = await localRequest<{id:string}>('', 'POST', { subject: 'Astronomy', chapter: 'Orbits' })
      const path = '/' + id + '/documents'
      if (status === 'scan') {
        const canvas = new OffscreenCanvas(10, 10)
        canvas.getContext('2d')!.fillRect(0, 0, 10, 10)
        const blob = await canvas.convertToBlob()
        await localRequest(path + '/stream', 'POST', { file: new File([blob], 'scan.png'), stage: async () => {} })
      } else if (status !== 'empty') {
        const doc = await localRequest<{id:string}>(path, 'POST', { name: 'notes.md', text: 'Private content' })
        if (status === 'excluded') await localRequest(path + '/' + doc.id, 'PATCH', { excluded_pages: [1] })
      }
      return id
    }, status)
    await page.goto('/?space=' + id)
    const tutor = page.getByRole('region', { name: 'AI 辅导' })
    const input = tutor.getByLabel('向 AI 追问')
    const ask = tutor.getByRole('button', { name: '预览外发' })
    if (status === 'empty') {
      await input.fill('请解释这段话。')
      await ask.click()
      await expect(tutor.getByRole('alert')).toHaveText('请先选择可用原文。')
      await expect(page.evaluate(async ({id, query}) => {
        const { localRequest } = await import('../src/localVault.ts')
        const path = '/' + id + '/tutor/'
        const { token } = await localRequest<{ token: string }>(path + 'preview', 'POST', {
          query, model_role: 'main', output_language: 'zh-CN',
        })
        const { reply } = await localRequest<{ reply: Promise<string> }>(path + 'stream', 'POST', {
          token, confirm: 'false', signal: new AbortController().signal,
        })
        return reply
      }, {id, query})).rejects.toThrow('请重新预览。')
    }
    if (status === 'readable') {
      await input.fill('这份文档里的概念是什么意思？')
      await ask.click()
      await expect(tutor.locator('blockquote')).toHaveText('Private content')
      await tutor.getByRole('button', { name: '取消外发' }).click()
    }
    await input.fill(query)
    await ask.click()
    const preview = tutor.getByRole('region', { name: '外发预览' })
    const count = status === 'empty' ? 0 : 1
    await expect(preview).toContainText('资料清单 · ' + count)
    await expect(preview.locator('blockquote')).toHaveCount(0)
    await expect(preview).toContainText('问题和资料清单')
    expect(calls).toHaveLength(0)
    await preview.getByRole('button', { name: '授权并发送' }).click()
    await expect(tutor).toContainText('Received')
    expect(calls).toHaveLength(1)
    const [system, user] = calls[0].messages
    expect(JSON.parse(user.content)).toEqual({ query, passages: [] })
    expect(system.content).toContain('"count":' + count)
    expect(system.content).not.toContain('Private content')
    if (count) expect(system.content).toContain(status === 'scan' ? 'scan.png' : 'notes.md')
  })
}

import { lessons } from './formats'
import { readFileSync } from 'node:fs'

test('textbook outline selects active pages and renders at most two page images', async ({ page }) => {
  lessons()
  await page.goto('/')
  const results = await page.evaluate(async data => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{id:string}>('', 'POST', { subject:'Biology', chapter:'Oceans' })
    const url = '/' + id + '/documents/'
    const doc = await localRequest<{id:string}>(url+'stream','POST',{
      file:new File([new Uint8Array(data)], 'book.pdf'), stage:async () => {},
    })
    await localRequest(url+doc.id,'PATCH',{ excluded_pages:[5] })
    const search = (body:object) => localRequest<import('../src/api').Citation[]>('/'+id+'/search','POST',body)
    return {
      byTitle: await search({query:'Seagrass',images:true}),
      followUp: await search({query:'Explain it?',previous:'Seagrass'}),
    }
  }, Array.from(readFileSync(test.info().outputPath('lessons/textbook.pdf'))))
  expect(results.byTitle.map(r => r.page)).toEqual([4,6,7])
  expect(results.byTitle.filter(r => r.page_image?.startsWith('data:image/png;base64,'))).toHaveLength(2)
  expect(results.followUp.map(r => r.page)).toEqual([4,6,7])
  expect(results.followUp.every(r => !r.page_image)).toBe(true)
})

test('LocalVault reads native files for textbook previews, figure crops and recordings', async ({page}) => {
  const pdf = lessons()[3].buffer
  await page.goto('/')
  const result = await page.evaluate(async bytes => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{id:string}>('', 'POST', {subject:'Geography',chapter:'Tides'})
    const path = '/' + id + '/documents/'
    const doc = await localRequest<import('../src/api').SourceDocument>(path+'stream','POST',{
      file:new File([new Uint8Array(bytes)], 'tides.pdf'), stage:async () => {},
    })
    const form = new FormData()
    form.set('file',new File(['RIFF'], 'note.wav',{type:'audio/wav'}))
    form.set('media',JSON.stringify({name:'note.wav',source:'local',start:0,cues:[{start:0,end:1,text:'Coast'}]}))
    const track = await localRequest<{id:string}>('/'+id+'/media','POST',form)
    const {blobs} = await localRequest<import('../src/syncVault').Archive>('/sync','GET')
    const reads:string[] = []
    Object.assign(window,{ isTauri:true, __TAURI_INTERNALS__:{
      invoke(command:string, {hash}:{hash:string}) {
        if (command !== 'read_blob' || !(hash in blobs)) throw new Error('Unexpected native request')
        reads.push(atob(blobs[hash]).slice(0,4))
        return blobs[hash]
      },
    }})
    const hits = await localRequest<import('../src/api').Citation[]>('/'+id+'/search','POST',{query:'Diagram of tides',images:true})
    const crop = await localRequest<{box:number[]}>(path+doc.id+'/pages/1/crop/'+doc.figure_hashes[0][0],'GET')
    const audio = await localRequest<Uint8Array>(path+track.id+'/media/recording','GET')
    return {reads, preview:hits[0].page_image?.slice(0,14), box:crop.box, audio:new TextDecoder().decode(audio)}
  }, Array.from(pdf))
  expect(result.preview).toBe('data:image/png')
  expect(result.box).toHaveLength(4)
  expect(result.audio).toBe('RIFF')
  expect(result.reads).toEqual(['%PDF','%PDF','RIFF'])
})
