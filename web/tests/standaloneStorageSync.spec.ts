import { pick, openStudyActions, openSync } from './nav'
import { expect, test, type Page } from '@playwright/test'
import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createHash, createHmac } from 'node:crypto'
import { unzipSync } from 'fflate'

const account = 'student'
const secret = 'synthetic-storage-credential'
const path = '/src/localVault.ts'

function signed(req:IncomingMessage, body:Buffer) {
  const amz = String(req.headers['x-amz-date'])
  const date = amz.slice(0,8)
  const hash = createHash('sha256').update(body).digest('hex')
  if (!/^\d{8}T\d{6}Z$/.test(amz) || hash !== req.headers['x-amz-content-sha256']) return false
  const [path,query=''] = req.url!.split('?')
  if (query.split('&').sort().join('&') !== query) return false
  const headers = 'host;x-amz-content-sha256;x-amz-date'
  const canonical = [
    req.method,path,query,'host:'+req.headers.host,'x-amz-content-sha256:'+hash,'x-amz-date:'+amz,'',headers,hash,
  ].join('\n')
  const scope = [date,'auto','s3','aws4_request']
  let key:Buffer = Buffer.from('AWS4'+secret)
  for (const part of scope) key = createHmac('sha256',key).update(part).digest()
  const payload = ['AWS4-HMAC-SHA256',amz,scope.join('/'),createHash('sha256').update(canonical).digest('hex')].join('\n')
  const signature = createHmac('sha256',key).update(payload).digest('hex')
  return req.headers.authorization === 'AWS4-HMAC-SHA256 Credential='+account+'/'+scope.join('/')+
    ', SignedHeaders='+headers+', Signature='+signature
}

async function service(kind:'WebDAV'|'S3'='WebDAV', root='/vault/') {
  const objects = new Map<string,Buffer>()
  const methods:string[] = []
  const dirs = new Set<string>()
  const storage = { writable:true, readable:true }
  const server = createServer(async (req,res) => {
    const method = req.method!
    const url = new URL(req.url!,'http://localhost')
    const key = decodeURIComponent(url.pathname.slice(root.length))
    const chunks = []
    for await (const part of req) chunks.push(part)
    const body = Buffer.concat(chunks)
    const send = (status:number, data?:string|Buffer) => {res.writeHead(status);res.end(data)}
    res.setHeader('Access-Control-Allow-Origin','*')
    res.setHeader('Access-Control-Allow-Methods','GET, PUT, DELETE, PROPFIND, MKCOL')
    res.setHeader('Access-Control-Allow-Headers','authorization, depth, content-type, x-amz-date, x-amz-content-sha256')
    if (method === 'OPTIONS') return send(204)
    if (!url.pathname.startsWith(root)) return send(404)
    methods.push(method+' '+key)
    if (kind === 'S3') {
      if (!signed(req,body)) return send(403)
      if (method === 'MKCOL' || method === 'PROPFIND') return send(405)
      if (method === 'GET' && !key && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix')!
        const token = url.searchParams.get('continuation-token')
        const items = [...objects.keys()].filter(k => k.startsWith(prefix)).sort()
        const index = token ? items.indexOf(token.slice(3))+1 : 0
        const more = index+1 < items.length
        const data = items.length ? '<Contents><Key>'+items[index]+'</Key></Contents>' : ''
        const next = more ? '<NextContinuationToken>+/='+items[index]+'</NextContinuationToken>' : ''
        return send(200,'<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'+
          '<IsTruncated>'+more+'</IsTruncated>'+data+next+'</ListBucketResult>')
      }
    } else if (req.headers.authorization !== 'Basic '+Buffer.from(account+':'+secret).toString('base64')) return send(401)
    if (method === 'MKCOL') {
      if (!storage.writable) return send(403)
      if (dirs.has(key)) return send(405)
      dirs.add(key)
      return send(201)
    }
    if (method === 'PROPFIND' && req.headers.depth === '1') {
      const items = [...objects.keys()].filter(k => k.startsWith(key))
      return send(207,'<d:multistatus xmlns:d="DAV:">'+[key,...items].map(k =>
        '<d:response><d:href>'+root+k+'</d:href></d:response>').join('')+'</d:multistatus>')
    }
    if (method === 'PUT') {
      if (!storage.writable) return send(403)
      const folder = key.slice(0,key.lastIndexOf('/')+1)
      if (kind === 'WebDAV' && folder && !dirs.has(folder)) return send(409)
      objects.set(key,body)
      return send(201)
    }
    if (method === 'DELETE') return send(objects.delete(key)?204:404)
    if (method === 'GET') {
      if (!storage.readable) return send(403)
      return objects.has(key) ? send(200,objects.get(key)) : send(404)
    }
    send(405)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const endpoint = 'http://127.0.0.1:'+(server.address() as AddressInfo).port+root
  return {objects,methods,storage,endpoint,close(){ server.close();server.closeAllConnections() }}
}

test('Nextcloud and Cloudflare R2 build dedicated sync targets and isolate credentials', async ({page}) => {
  const cloud = 'https://cloud.example.invalid/school/remote.php/dav/files/student'
  const id = '0123456789abcdef0123456789abcdef'
  const bucket = 'https://'+id+'.r2.cloudflarestorage.com/verafolio-study'
  const nextcloud = await service('WebDAV', new URL(cloud).pathname+'/VeraFolio/')
  const r2 = await service('S3','/verafolio-study/')
  try {
    await page.route('https://**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      const storage = url.origin === new URL(cloud).origin ? nextcloud : url.origin === new URL(bucket).origin ? r2 : null
      if (!storage) return route.abort()
      const response = await route.fetch({url:new URL(storage.endpoint).origin + url.pathname + url.search,
        headers:{...req.headers(),host:url.host}})
      await route.fulfill({response})
    })
    await page.goto('/')
    const settings = await openSync(page,'WebDAV / S3')
    const address = settings.getByLabel('存储地址')
    const save = settings.getByRole('button',{name:'检查读写并保存'})
    await settings.getByRole('button',{name:'Nextcloud'}).click()
    const dav = settings.getByLabel('Nextcloud WebDAV 地址')
    await dav.fill(cloud+'/?token=private')
    await expect(settings.getByRole('alert')).toContainText('HTTPS')
    await expect(address).toHaveValue('')
    await dav.fill(cloud+'/')
    await expect(address).toHaveValue(cloud+'/VeraFolio')
    await settings.getByLabel('WebDAV 用户名').fill(account)
    await settings.getByLabel('应用密码').fill(secret)
    await save.click()
    await expect(settings).toContainText(cloud+'/VeraFolio')
    expect(nextcloud.methods[0]).toBe('MKCOL ')
    expect(nextcloud.objects.size).toBe(0)
    await expect(dav).toHaveValue(cloud)
    await settings.getByLabel('WebDAV 用户名').fill(account)
    await settings.getByLabel('应用密码').fill(secret)
    await pick(settings.getByLabel('存储类型'), 'S3')
    await expect(settings.getByLabel('Access Key ID')).toHaveValue('')
    await expect(settings.getByLabel('Secret Access Key')).toHaveValue('')
    await settings.getByRole('button',{name:'Cloudflare R2'}).click()
    await settings.getByLabel('Cloudflare Account ID').fill(id)
    await settings.getByLabel('存储桶名称').fill('first-bucket')
    await settings.getByLabel('Access Key ID').fill('discard')
    await settings.getByLabel('Secret Access Key').fill('discard')
    await settings.getByLabel('存储桶名称').fill('verafolio-study')
    await expect(settings.getByLabel('Access Key ID')).toHaveValue('')
    await expect(settings.getByLabel('Secret Access Key')).toHaveValue('')
    await expect(address).toHaveValue(bucket)
    await expect(settings.getByLabel('区域')).not.toBeEditable()
    await settings.getByLabel('Access Key ID').fill(account)
    await settings.getByLabel('Secret Access Key').fill(secret)
    await save.click()
    await expect(settings).toContainText(bucket)
    await expect(settings.getByLabel('存储桶名称')).toHaveValue('verafolio-study')
    await expect(settings.getByLabel('Secret Access Key')).toHaveValue('')
    expect(r2.objects.size).toBe(0)
  } finally {nextcloud.close(); r2.close()}
})

test('WebDAV probe verifies a read after write and never sends study data before consent', async ({page}) => {
  const {objects,methods,storage,endpoint,close} = await service()
  try {
    await page.goto('/')
    const settings = await openSync(page, 'WebDAV / S3')
    await settings.getByLabel('存储地址').fill(endpoint,{timeout:3000})
    await settings.getByLabel('WebDAV 用户名').fill(account)
    await settings.getByLabel('应用密码').fill(secret)
    const save = settings.getByRole('button',{name:'检查读写并保存'})
    storage.readable = false
    await save.click()
    await expect(settings.getByRole('alert')).toContainText('读写')
    await expect(page.getByRole('banner')).toContainText('本地独立')
    expect(objects.size).toBe(0)
    storage.readable = true
    await save.click()
    await expect(settings).toContainText('待同步')
    await expect(page.getByRole('banner')).toContainText('待同步')
    expect(objects.size).toBe(0)
    for (const method of ['MKCOL','PUT','GET','DELETE','PROPFIND'])
      expect(methods.some(s => s.startsWith(method+' '))).toBe(true)
    expect(await page.evaluate(() => JSON.stringify([localStorage,sessionStorage]))).not.toContain(secret)
    await page.reload()
    const saved = await openSync(page, 'WebDAV / S3')
    await expect(saved.getByLabel('存储地址')).toHaveValue(endpoint.slice(0,-1))
    await expect(saved.getByLabel('应用密码')).toHaveValue('')
    await saved.getByLabel('存储地址').fill('http://unsafe.invalid')
    await saved.getByLabel('WebDAV 用户名').fill(account)
    await saved.getByLabel('应用密码').fill('rejected')
    await saved.getByRole('button',{name:'检查读写并保存'}).click()
    await expect(saved.getByRole('alert')).toBeVisible()
    await page.reload()
    await expect((await openSync(page, 'WebDAV / S3')).getByLabel('存储地址')).toHaveValue(endpoint.slice(0,-1))
  } finally {close()}
})

async function setup(page:Page,endpoint:string,kind:'WebDAV'|'S3') {
  const settings = await openSync(page, 'WebDAV / S3')
  if (kind === 'S3') {
    await pick(settings.getByLabel('存储类型'), 'S3')
    await settings.getByLabel('区域').fill('auto')
  }
  await settings.getByLabel('存储地址').fill(endpoint)
  await settings.getByLabel(kind === 'S3'?'Access Key ID':'WebDAV 用户名').fill(account)
  await settings.getByLabel(kind === 'S3'?'Secret Access Key':'应用密码').fill(secret)
  await settings.getByRole('button',{name:'检查读写并保存'}).click()
  await expect(page.getByRole('banner')).toContainText('待同步')
}

async function sync(page:Page) {
  await Promise.all([page.waitForEvent('load',{timeout:12000}),
    page.getByRole('button',{name:'立即同步'}).click({timeout:3000})])
  await openStudyActions(page)
  await expect(page.getByRole('banner')).toContainText('已同步')
}

test('Jianguoyun creates its WebDAV folder, exchanges data and rejects partial listings', async ({page,browser,baseURL}) => {
  const endpoint = 'https://dav.jianguoyun.com/dav/VeraFolio'
  const relay = baseURL+'/dav/VeraFolio/'
  const account = 'student@example.invalid'
  const folders = new Set<string>()
  const files = new Map<string,Buffer>()
  let failure = ''
  const peer = await browser.newPage({viewport:page.viewportSize()!})
  try {
    for (const tab of [page,peer]) {
      await tab.route('https://**/*',route => route.abort())
      await tab.route('**/dav/**',async route => {
        const req = route.request()
        const method = req.method()
        const reply = (status:number,body?:string|Buffer) => route.fulfill({status,body})
        if (!req.url().startsWith(relay) || req.headers()['x-verafolio-jianguoyun'] !== '1') return route.abort()
        const key = req.url().slice(relay.length)
        if (req.headers().authorization !== 'Basic '+Buffer.from(account+':'+secret).toString('base64')) return reply(401)
        if (method === 'MKCOL') {
          if (key && !folders.has('')) return reply(409)
          if (folders.has(key)) return reply(405)
          folders.add(key)
          return reply(201)
        }
        if (method === 'PROPFIND' && req.headers().depth === '1' && folders.has(key)) {
          if (failure === 'rate') return reply(429)
          const items = [...files.keys()].filter(k=>k.startsWith(key))
          if (failure === 'limit' && key === 'blobs/')
            for (let i=0;i<749;i++) items.push(key+i.toString(16).padStart(64,'0'))
          const root = key === 'segments/' ? '/VeraFolio/' : '/dav/VeraFolio/'
          return reply(207,'<D:multistatus xmlns:D="DAV:">'+[key,...items].map(k =>
            '<D:response><D:href>'+root+k.replaceAll('-','&#45;').replaceAll('.','%2E')+
            '</D:href></D:response>').join('')+'</D:multistatus>')
        }
        if (method === 'PUT') {
          files.set(key,req.postDataBuffer()!)
          return reply(201)
        }
        if (method === 'GET' && files.has(key)) return reply(200,files.get(key))
        if (method === 'DELETE' && files.delete(key)) return reply(204)
        return reply(404)
      })
      await tab.goto('/')
      const settings = await openSync(tab,'WebDAV / S3')
      await settings.getByRole('button',{name:'坚果云',exact:true}).click({timeout:3000})
      await expect(settings.getByLabel('存储地址')).toHaveValue(endpoint)
      await expect(settings.getByLabel('存储地址')).not.toBeEditable()
      await settings.getByLabel('坚果云账号').fill(account)
      await settings.getByLabel('应用密码').fill(secret)
      await settings.getByRole('button',{name:'检查读写并保存'}).click()
      await expect(tab.getByRole('banner')).toContainText('待同步')
      expect([...folders]).toEqual(['','segments/','blobs/','checkpoints/'])
      if (tab === page) {
        expect(files.size).toBe(0)
        await tab.evaluate(async path => (await import(path)).localRequest('','POST',{subject:'Astronomy',chapter:'Moon'}),path)
      }
      await sync(tab)
    }
    await expect(peer.getByRole('option',{name:'Astronomy · Moon'})).toHaveCount(1)
    const settings = await openSync(peer,'WebDAV / S3')
    await expect(settings.getByLabel('存储地址')).toHaveValue(endpoint)
    for (failure of ['rate','limit']) {
      await settings.getByRole('button',{name:'立即同步'}).click()
      await expect(peer.getByRole('banner')).toContainText('同步失败')
      await expect(settings.getByRole('alert')).toContainText(failure === 'limit'?'750':'同步未完成')
    }
  } finally {await peer.close()}
})

test('a sprint tracks same-named sources separately after sync and page exclusion', async ({page,browser}) => {
  await page.goto('/')
  const original = await page.evaluate(async path => {
    const {localRequest:run} = await import(path)
    const {id} = await run('','POST',{subject:'Astronomy',chapter:'Moon'})
    const space = '/'+id
    for (const text of ['The moon has many impact craters.', 'Earth has one natural satellite.'])
      await run(space+'/documents','POST',{name:'guide.md', text})
    const options = {minutes:15}
    const plan = await run(space+'/sprint','POST',options)
    const {practice} = await run(space,'PATCH',{start_sprint:options,confirmed_plan:plan})
    const result = await run(space,'PATCH',{practice_token:practice.batch_token,response:'√'})
    return {space,plan,topic:practice.topic,source:result.practice.feedback.citation.document_id,
      snapshot:await run('/sync','GET')}
  },path)
  expect(original.plan.covered).toHaveLength(2)
  const [first,second] = original.plan.covered
  expect(first.topic).toBe(original.topic)
  expect(second.topic).not.toBe(first.topic)
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const restored = await peer.evaluate(async ({path,original}) => {
    const {localRequest:run} = await import(path)
    const {space,source,snapshot} = original
    await run('/sync','PUT',snapshot)
    const {sprint,sprint_done} = await run(space,'GET')
    const other = (await run(space+'/documents','GET')).find((d:{id:string})=>d.id!==source)
    await run(space+'/documents/'+other.id,'PATCH',{excluded_pages:[1]})
    const completed = await run(space,'GET')
    await run(space+'/documents/'+other.id,'PATCH',{excluded_pages:[]})
    await run(space+'/documents/'+source,'PATCH',{excluded_pages:[1]})
    const remaining = await run(space,'GET')
    return {sprint,sprint_done,completed:completed.sprint.covered,history:completed.personal_history[0].attempt.topic,
      plan:remaining.sprint,done:remaining.sprint_done}
  },{path,original})
  await peer.close()
  expect(restored.sprint).toEqual(original.plan)
  expect(restored.sprint_done).toEqual([first.topic])
  expect(restored.completed).toEqual([first])
  expect(restored.history).toBe(first.topic)
  expect(restored.plan.covered).toEqual([second])
  expect(restored.done).toEqual([])
})

test('source deletion keeps mixed attempts without retaining automatic titles in history or old sprint plans', async ({page,browser}) => {
  await page.goto('/')
  const original = await page.evaluate(async path => {
    const {localRequest:run} = await import(path)
    const {id} = await run('','POST',{subject:'Astronomy',chapter:'Moon'})
    const space = '/'+id
    const doc = await run(space+'/documents/stream','POST',{
      file:new File(['# Hidden heading\nThe moon has many impact craters.'],'confidential.md'),stage:async()=>{},
    })
    const {topics} = (await run(space+'/documents','GET'))[0]
    await run(space+'/questions','POST',{document_id:doc.id,page:1,topic:topics[0],prompt:'Is it round?',
      options:['√','×'],answer:'√',confirm:true})
    const {draft,questions} = await run(space,'PATCH',{study_mode:'direct_test'})
    const sheet = questions.map(()=> '×').join(',')
    const result = await run(space+'/submissions','POST',{...draft,sheet,confirm_submission:true})
    const options = {minutes:15}
    const plan = await run(space+'/sprint','POST',options)
    const {practice} = await run(space,'PATCH',{start_sprint:options,confirmed_plan:plan})
    await run(space,'PATCH',{practice_token:practice.batch_token,response:'√'})
    const topicsBefore = [...result.attempts.map((a:{topic:string})=>a.topic),practice.topic]
    return {space,doc:doc.id,topic:topics[0],snapshot:await run('/sync','GET'),topicsBefore,plan}
  },path)
  const prior = await browser.newPage()
  await prior.goto(page.url())
  const restored = await prior.evaluate(async ({path,original})=>{
    const {localRequest:run} = await import(path)
    const {space,snapshot} = original
    await run('/sync','PUT',snapshot)
    const {sprint,sprint_done} = await run(space,'GET')
    const {traces} = await run(space+'/memory','GET')
    return {sprint,sprint_done,topics:traces.map((r:{topic:string})=>r.topic)}
  },{path,original})
  expect(restored.sprint).toEqual(original.plan)
  expect(restored.sprint_done).toEqual([original.topicsBefore.at(-1)])
  expect(restored.topics).toEqual(original.topicsBefore)
  expect(restored.topics.some((t:string)=>t.includes('confidential.md'))).toBe(true)
  await prior.close()
  const history = await page.evaluate(async ({path,original})=>{
    const {localRequest:run} = await import(path)
    const {space,doc,snapshot} = original
    await run(space,'PATCH',{end_sprint:true})
    await run(space+'/documents/'+doc,'DELETE')
    await run('/sync','PUT',snapshot)
    return (await run('/sync','GET')).events.filter((e:{space_id:string})=>e.space_id===space.slice(1))
  },{path,original})
  const attempts = history.filter((e:{entity_kind:string})=>e.entity_kind==='attempts')
  expect(attempts).toHaveLength(original.topicsBefore.length)
  expect(attempts).toContainEqual(expect.objectContaining({payload:expect.objectContaining({
    verification_status:'user_confirmed',topic:original.topic,choice:'×',
  })}))
  expect(JSON.stringify(history)).not.toContain('confidential.md')
})

test('deleted documents leave only tombstones in backups and the first WebDAV upload', async ({page}) => {
  const {endpoint,objects,close} = await service()
  try {
    await page.goto('/')
    await expect(page.getByRole('banner')).toContainText('408')
    const {archive,doc} = await page.evaluate(async path => {
      const {localRequest:run} = await import(path)
      const {id} = await run('', 'POST', {subject:'Astronomy',chapter:'Moon'})
      const root = '/'+id+'/documents/'
      const doc = await run(root+'stream','POST',{
        file:new File(['# Moon\nPrivate lunar sample'],'secret.md'), stage:async()=>{},
      })
      await run(root+doc.id,'DELETE')
      return {archive:Array.from(await run('/archive','GET',[id]) as Uint8Array),doc:doc.id}
    },path)
    const files = unzipSync(Uint8Array.from(archive))
    expect(Object.keys(files).filter(k=>k.startsWith('blobs/'))).toEqual([])
    const history = Buffer.from(files['history.json']).toString()
    expect(history).not.toMatch(/Private lunar sample|secret\.md/)
    expect(JSON.parse(history)).toContainEqual(expect.objectContaining({entity_id:doc,op:'delete'}))
    await setup(page,endpoint,'WebDAV')
    await sync(page)
    expect([...objects.keys()].filter(k=>k.startsWith('blobs/'))).toEqual([])
    const remote = Buffer.concat([...objects.values()]).toString()
    expect(remote).toContain(doc)
    expect(remote).not.toMatch(/Private lunar sample|secret\.md/)
  } finally {close()}
})

for (const target of ['Hub','WebDAV'])
test(target+' skips stale material when the first pull contains a document tombstone', async ({page}) => {
  const {endpoint,objects,close} = await service()
  try {
    await page.goto('/')
    await expect(page.getByRole('banner')).toContainText('408')
    const tombstone = await page.evaluate(async path => {
      const {localRequest:run} = await import(path)
      const {id} = await run('', 'POST', {subject:'Astronomy',chapter:'Moon'})
      const doc = await run('/'+id+'/documents/stream','POST',{
        file:new File(['# Moon\nPrivate lunar sample'],'secret.md'),stage:async()=>{},
      })
      return {space_id:id,entity_id:doc.id,entity_kind:'documents',op:'delete',hlc:[1,0],
        device_id:crypto.randomUUID(),event_id:crypto.randomUUID(),payload:{},blob_hashes:[]}
    },path)
    if (target === 'Hub') {
      await page.route('**/api/sync/**',async route => {
        const request = route.request()
        if (request.url().endsWith('/pull')) {
          const {pending,hashes} = request.postDataJSON()
          return route.fulfill({json:{cursor:1,events:[tombstone],missing:pending,missing_blobs:hashes}})
        }
        objects.set(request.url(),request.postDataBuffer()!)
        return route.fulfill({json:{cursor:2,events:[]}})
      })
      await page.evaluate(async path =>
        (await import(path)).localRequest('/sync','POST',{endpoint:location.origin,token:''}),path)
    } else {
      const segment = Buffer.from(JSON.stringify([tombstone]))
      const hash = createHash('sha256').update(segment).digest('hex')
      objects.set('segments/'+tombstone.device_id+'.'+hash+'.json',segment)
      await setup(page,endpoint,'WebDAV')
      await sync(page)
    }
    expect(Buffer.concat([...objects.values()]).toString()).not.toMatch(/Private lunar sample|secret\.md/)
    const remaining = await page.evaluate(async path => (await import(path)).localRequest('/sync','GET'),path)
    expect(remaining.blobs).toEqual({})
    expect(remaining.events).toContainEqual(tombstone)
  } finally {close()}
})

test('sync requires the endpoint shown when the student clicked, even after another tab changes settings', async ({page,context}) => {
  const first = await service()
  const second = await service()
  try {
    await page.goto('/')
    await setup(page,first.endpoint,'WebDAV')
    const tab = await context.newPage()
    await tab.goto(page.url())
    const panel = await openSync(tab, 'WebDAV / S3')
    await panel.getByLabel('存储地址').fill(second.endpoint)
    await panel.getByLabel('WebDAV 用户名').fill(account)
    await panel.getByLabel('应用密码').fill(secret)
    await panel.getByRole('button',{name:'检查读写并保存'}).click()
    await expect(panel).toContainText(second.endpoint.slice(0,-1))
    await expect(page.getByRole('region',{name:'个人设置'})).toContainText(first.endpoint.slice(0,-1))
    await page.getByRole('button',{name:'立即同步'}).click()
    await expect(page.getByRole('banner')).toContainText('同步失败',{timeout:3000})
    expect(second.objects.size).toBe(0)
    await tab.getByRole('button',{name:'移除本机同步配置'}).click()
    await expect(page.getByRole('banner')).toContainText('本地独立')
  } finally {first.close();second.close()}
})

for (const kind of ['WebDAV','S3'] as const)
test(kind+' preserves the first complete sheet when both peers submit a shared draft', async ({page,browser}) => {
  const {endpoint,close} = await service(kind)
  const peer = await browser.newPage({viewport:page.viewportSize()!})
  try {
    await page.goto('/')
    await peer.goto(page.url())
    const {id,draft} = await page.evaluate(async path => {
      const {localRequest:run} = await import(path)
      const {id} = await run('','POST',{subject:'Sky',chapter:'Stars'})
      await run('/'+id+'/documents','POST',{name:'Night',text:'North star\n\nSouthern Cross'})
      const {draft} = await run('/'+id,'PATCH',{study_mode:'direct_test'})
      return {id,draft}
    },path)
    for (const tab of [page,peer]) {
      await setup(tab,endpoint,kind)
      await sync(tab)
    }
    const read = (tab:Page) => tab.evaluate(async ({path,id}) => {
      const {localRequest:run} = await import(path)
      return {result:(await run('/'+id,'GET')).result,memory:await run('/'+id+'/memory','GET')}
    },{path,id})
    for (const tab of [page,peer]) {
      const sheet = tab===page || kind==='S3' ? '√?,×' : '×,√'
      await tab.evaluate(async ({path,id,draft,sheet}) =>
        (await import(path)).localRequest('/'+id+'/submissions','POST',{...draft,sheet,confirm_submission:true}),
        {path,id,draft,sheet})
    }
    const expected = await read(page)
    expect(expected.memory.traces).toHaveLength(2)
    expect(expected.memory.facts).toHaveLength(1)
    for (const tab of kind==='WebDAV'?[peer,page,peer]:[page,peer,page]) {
      await openSync(tab, 'WebDAV / S3')
      await sync(tab)
    }
    for (const tab of [page,peer]) expect(await read(tab)).toEqual(expected)
  } finally {close();await peer.close()}
})

for (const kind of ['WebDAV','S3'] as const)
test(kind+' peers converge after concurrent offline attempts, retry bad blobs, and transfer only deltas', async ({page,browser}) => {
  test.setTimeout(60000)
  const {endpoint,objects,methods,close} = await service(kind)
  const peer = await browser.newPage({viewport:page.viewportSize()!})
  try {
    await page.goto('/')
    await peer.goto(page.url())
    const text = '# Moon\nLunar orbit'
    const id = await page.evaluate(async ({path,text}) => {
      const {localRequest:run} = await import(path)
      const {id} = await run('', 'POST', {subject:'Astronomy', chapter:'Moon'})
      await run('/'+id+'/documents/stream','POST',{file:new File([text],'Moon.md'),stage:async()=>{}})
      return id
    },{path,text})
    await setup(page,endpoint,kind)
    await sync(page)
    const blob = 'blobs/'+createHash('sha256').update(text).digest('hex')
    expect(objects.get(blob)?.toString()).toBe(text)
    const first = new Map(objects)
    objects.set(blob,Buffer.of(1))
    await setup(peer,endpoint,kind)
    await peer.getByRole('button',{name:'立即同步'}).click()
    await expect(peer.getByRole('banner')).toContainText('同步失败')
    expect(await peer.evaluate(async path => (await import(path)).localRequest('','GET'),path)).toHaveLength(1)
    objects.set(blob,Buffer.from(text))
    await sync(peer)
    for (const tab of [page,peer]) {
      await tab.context().setOffline(true)
      await tab.evaluate(async ({id,path,sheet}) => {
        const {localRequest:run} = await import(path)
        const {draft} = await run('/'+id,'PATCH',{study_mode:'direct_test'})
        await run('/'+id+'/submissions','POST',{...draft,sheet,confirm_submission:true})
        await run('/'+id,'PATCH',{study_mode:'learn_then_test'})
      },{id,path,sheet:tab===page?'√':'×'})
      await expect(tab.getByRole('banner')).toContainText('待同步')
      await tab.context().setOffline(false)
      await openSync(tab, 'WebDAV / S3')
    }
    await Promise.all([sync(page),sync(peer)])
    for (const tab of [page,peer]) {
      await openSync(tab, 'WebDAV / S3')
      await sync(tab)
    }
    const state = (tab:Page) => tab.evaluate(async ({path,id}) => {
      const {personal_history,personal_summary} = await (await import(path)).localRequest('/'+id,'GET')
      return {personal_history,personal_summary}
    },{path,id})
    const result = await state(page)
    expect(result.personal_history).toHaveLength(2)
    expect(await state(peer)).toEqual(result)
    for (const [name,bytes] of first) expect(objects.get(name)).toEqual(bytes)
    expect(methods.filter(m => m.startsWith('PUT blobs/'))).toHaveLength(1)
    expect([...objects.keys()].filter(k => k.startsWith('segments/')).length).toBeGreaterThanOrEqual(3)
    expect([...objects.keys()].some(k => k.startsWith('checkpoints/'))).toBe(true)
    expect(Buffer.concat([...objects.values()]).toString()).not.toContain(secret)
    const archive = await page.evaluate(async ({path,id}) => Array.from(
      await (await import(path)).localRequest('/archive','GET',[id]) as Uint8Array),{path,id})
    const backup = Buffer.concat(Object.values(unzipSync(Uint8Array.from(archive)))).toString()
    for (const value of [secret,account,endpoint]) expect(backup).not.toContain(value)
    methods.length = 0
    await openSync(page, 'WebDAV / S3')
    await sync(page)
    expect(methods.filter(m => /^(PUT|GET) (blobs|segments)\//.test(m))).toEqual([])
    const memory = (tab:Page, method:string, body?:object) => tab.evaluate(async ({id,path,method,body}) =>
      (await import(path)).localRequest('/'+id+'/memory',method,body),{id,path,method,body})
    await memory(peer,'PUT',{markdown:'Stale private draft'})
    await memory(page,'DELETE',{confirm:true})
    for (const tab of [page,peer]) {
      await openSync(tab, 'WebDAV / S3')
      await sync(tab)
      expect(await memory(tab,'GET')).toMatchObject({traces:[],facts:[],profile:{markdown:''}})
    }
    expect(Buffer.concat([...objects.values()]).toString()).not.toContain('Stale private draft')
    await page.evaluate(async ({id,path}) => (await import(path)).localRequest('/'+id,'DELETE'),{id,path})
    for (const tab of [page,peer]) {
      await openSync(tab, 'WebDAV / S3')
      await sync(tab)
      await expect(tab.getByRole('option',{name:'Astronomy · Moon'})).toHaveCount(0)
    }
  } finally {close();await peer.close()}
})
