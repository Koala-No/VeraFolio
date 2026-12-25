import { expect, test } from '@playwright/test'
import { pick, openPane, openSettings } from './nav'

const captions = { name:'lesson.vtt', mimeType:'text/vtt', buffer:Buffer.from('WEBVTT\n\n' +
  Array.from({length:12}, (_,i) => '00:' + String(i).padStart(2,'0')+'.000 --> 00:' + String(i+1).padStart(2,'0')+
    '.000\n' + ['Water lilies','Floating leaves','Spring flowers','Pollen','Roots','Light','Plant cells','Leaves','Chlorophyll','Flowers','Yellow petals','Seeds'][i]).join('\n\n')) }

test('A local recording follows its transcript and keeps notes on reload', async ({page}, info) => {
  const audio = Buffer.alloc(44+12*8000,128)
  audio.write('RIFF')
  audio.writeUInt32LE(audio.length-8,4)
  audio.write('WAVEfmt ',8)
  audio.writeUInt32LE(16,16)
  audio.writeUInt16LE(1,20)
  audio.writeUInt16LE(1,22)
  audio.writeUInt32LE(8000,24)
  audio.writeUInt32LE(8000,28)
  audio.writeUInt16LE(1,32)
  audio.writeUInt16LE(8,34)
  audio.write('data',36)
  audio.writeUInt32LE(audio.length-44,40)
  await page.goto('/')
  await openPane(page,'资料与目录')
  await page.getByRole('button',{name:'导入资料'}).click()
  await page.getByText('音视频与字幕',{exact:true}).click({timeout:5000})
  await page.getByLabel('本地音视频').setInputFiles({name:'Lake.wav',mimeType:'audio/wav',buffer:audio})
  await page.getByLabel('字幕文件').setInputFiles(captions)
  await page.getByRole('button',{name:'导入字幕'}).click()
  const study = page.getByRole('region',{name:'字幕学习'})
  const video = study.locator('video')
  await expect.poll(() => video.evaluate((v:HTMLVideoElement) => v.duration)).toBe(12)
  await study.getByLabel('搜索字幕').fill('Yellow')
  await study.getByRole('button',{name:/Yellow petals/}).click()
  await expect.poll(() => video.evaluate((v:HTMLVideoElement) => v.currentTime)).toBe(10)
  await study.getByLabel('搜索字幕').fill('')
  await video.evaluate((v:HTMLVideoElement) => { v.currentTime = 8.2 })
  await expect(study.locator('[aria-current=time]')).toHaveText(/Chlorophyll/)
  await expect(study.locator('[aria-current=time]')).toBeInViewport()
  await study.getByLabel('时间笔记').fill('Check pigments')
  await video.evaluate((v:HTMLVideoElement) => { v.currentTime = 9.3 })
  await expect(study.locator('[aria-current=time]')).toHaveText(/Flowers/)
  await expect(study.getByRole('button',{name:'保存笔记'})).toContainText('00:00:08')
  await study.getByRole('button',{name:'保存笔记'}).click()
  await expect(study.getByRole('button',{name:/Check pigments/})).toBeVisible()
  if (info.project.name==='desktop') await expect(page.getByText('选择字幕或笔记可定位到对应时间。')).toBeVisible()
  await page.screenshot({path:info.outputPath('transcript-zh.png')})
  await page.reload()
  await openPane(page,'资料与目录')
  await page.getByRole('button',{name:'学习字幕'}).click()
  await study.getByRole('button',{name:/Check pigments/}).click()
  await expect.poll(() => video.evaluate((v:HTMLVideoElement) => v.currentTime)).toBeCloseTo(8.2)
  await page.emulateMedia({colorScheme:'dark'})
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.getByRole('button',{name:'Close settings'}).click()
  await openPane(page,'Study')
  await expect(page.getByLabel('Search transcript')).toBeVisible()
  if (info.project.name==='desktop') await expect(page.getByText('Select a caption or note to jump to its timestamp.')).toBeVisible()
  await page.screenshot({path:info.outputPath('transcript-en.png')})
})


for (const [input,host,part] of [
  ['BV1234567890','player.bilibili.com','1'],
  ['https://www.bilibili.com/video/BV1234567890/?p=3&t=4','player.bilibili.com','3'],
  ['https://youtu.be/qwertyuiopA?t=3','www.youtube-nocookie.com',null],
] as const) {
  test('Remote transcript waits for player consent '+input,async ({page})=>{
    let requests=0
    await page.route('https://'+host+'/**',r=>{ requests++; return r.fulfill({contentType:'text/html',body:'<p>fixture</p>'}) })
    await page.goto('/')
    await openPane(page,'资料与目录')
    await page.getByRole('button',{name:'导入资料'}).click()
    await page.getByText('音视频与字幕',{exact:true}).click()
    await page.getByLabel('视频链接').fill(input,{timeout:3000})
    await page.getByLabel('字幕文件').setInputFiles(captions)
    await page.getByRole('button',{name:'导入字幕'}).click()
    const study=page.getByRole('region',{name:'字幕学习'})
    await expect(study).toBeVisible()
    expect(requests).toBe(0)
    await study.getByRole('button',{name:/允许加载/}).click()
    await expect.poll(()=>requests).toBe(1)
    await expect(study.locator('iframe')).toHaveAttribute('src',new RegExp('^https://'+host+'/'))
    await study.getByRole('button',{name:/Yellow petals/}).click()
    await expect(study.locator('[aria-current=time]')).toContainText('Yellow petals')
    if (part) {
      const player = new URL((await study.locator('iframe').getAttribute('src'))!)
      expect(player.searchParams.get('p')).toBe(part)
      expect(player.searchParams.get('t')).toBe('10')
    }
  })
}

test('Transcript indexing sends only the approved caption text', async ({page}) => {
  const inputs: string[][] = []
  let finish!: () => void
  const indexed = new Promise<void>(resolve => { finish = resolve })
  await page.route('https://vectors.example/**', async route => {
    const { input } = route.request().postDataJSON()
    if (!input) return route.fulfill({json:{choices:[{message:{content:'OK'}}]}})
    inputs.push(input)
    if (input.length > 1) await indexed
    return route.fulfill({json:{data:input.map((_:string, index:number) => ({index, embedding:[1,2,3]}))}})
  })
  await page.goto('/')
  const id = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    return (await localRequest<{id:string}>('', 'POST', {subject:'Plants', chapter:'Lakes'})).id
  })
  await page.goto('/space/' + id)
  await openSettings(page)
  const settings = page.getByRole('region', {name:'个人设置'})
  await settings.getByText('模型与检索', {exact:true}).click()
  await settings.getByLabel('服务地址').fill('https://vectors.example/v1')
  await settings.getByLabel('主模型').fill('study')
  await settings.getByLabel('任务模型').fill('fast')
  await settings.getByLabel('嵌入模型').fill('semantic')
  await settings.getByRole('button',{name:'检查并保存'}).click()
  await expect(settings.getByRole('status')).toHaveText('连接成功，已保存。')
  await settings.getByRole('button',{name:'应用检索设置'}).click()
  await expect(settings.getByText(/当前索引.*semantic/)).toBeVisible()
  await settings.getByRole('button',{name:'关闭设置'}).click()
  await openPane(page,'资料与目录')
  await page.getByRole('button',{name:'导入资料'}).click()
  await page.getByText('音视频与字幕',{exact:true}).click()
  await page.getByLabel('视频链接').fill('BV1234567890')
  await page.getByLabel('字幕文件').setInputFiles(captions)
  const submit = page.getByRole('button',{name:'导入字幕'})
  await submit.click()
  const preview = page.getByRole('region',{name:'向量服务外发预览'})
  await expect(preview).toContainText('vectors.example')
  await expect(preview.getByRole('blockquote')).toHaveCount(12)
  await preview.getByRole('button',{name:'取消外发'}).click()
  expect(inputs).toEqual([['OK']])
  await submit.click()
  await expect(preview.getByRole('blockquote')).toHaveCount(12)
  const passages = await preview.getByRole('blockquote').allTextContents()
  await preview.getByRole('button',{name:'仅授权本次请求'}).click()
  await expect.poll(() => inputs).toEqual([['OK'],passages])
  await expect.soft(page.getByLabel('视频链接')).toBeDisabled({timeout:1500})
  await page.getByRole('button',{name:'关闭导入'}).click()
  await expect.soft(page.getByRole('button',{name:'导入资料'})).toBeDisabled({timeout:1500})
  finish()
  const open = page.getByRole('button',{name:'学习字幕'})
  await expect(open).toBeVisible()
  await expect(page.getByRole('button',{name:'导入资料'})).toBeEnabled()
  await expect(page.getByRole('region',{name:'字幕学习'})).not.toBeVisible()
  await open.click()
  await expect(page.getByRole('region',{name:'字幕学习'})).toBeVisible()
  expect(inputs).toEqual([['OK'],passages])
})

test('A short-link lookup stops at the approved host', async ({page}) => {
  const requests: string[] = []
  page.on('request', req => {
    if (/^https:\/\/(b23\.tv|offsite\.example)\//.test(req.url())) requests.push(req.url())
  })
  await page.route('https://b23.tv/**', route => route.fulfill({status:302, headers:{
    'access-control-allow-origin':'*', location:'https://offsite.example/redirect',
  }}))
  await page.goto('/')
  await openPane(page,'资料与目录')
  await page.getByRole('button',{name:'导入资料'}).click()
  await page.getByText('音视频与字幕',{exact:true}).click()
  const link = page.getByLabel('视频链接')
  await link.fill('https://b23.tv/approved')
  await page.getByLabel('字幕文件').setInputFiles(captions)
  const approved = page.getByRole('checkbox',{name:/允许解析短链接/})
  await approved.check()
  await link.fill('https://b23.tv/changed')
  await expect(approved).not.toBeChecked()
  expect(requests).toEqual([])
  await approved.check()
  await page.getByRole('button',{name:'导入字幕'}).click()
  await expect(page.getByRole('alert')).toContainText('BV')
  expect(requests).toEqual(['https://b23.tv/changed'])
})

test('YouTube follows overlapping SRT captions from the supplied entry time', async ({page}) => {
  await page.route('https://www.youtube-nocookie.com/**', route => route.fulfill({
    contentType:'text/html', body:'<script>addEventListener("message",e=>{' +
      'if(JSON.parse(e.data).event==="listening") parent.postMessage(JSON.stringify({' +
      'event:"infoDelivery",info:{currentTime:62.5}}),e.origin)})</script>',
  }))
  await page.goto('/')
  await openPane(page,'资料与目录')
  await page.getByRole('button',{name:'导入资料'}).click()
  await page.getByText('音视频与字幕',{exact:true}).click()
  await page.getByLabel('视频链接').fill('https://youtu.be/qwertyuiopA?t=1m')
  await page.getByLabel('字幕文件').setInputFiles({name:'review.srt', mimeType:'text/plain',
    buffer:Buffer.from('1\n00:01:00,000 --> 00:01:04,000\nEnergy\n\n' +
      '2\n00:01:02,000 --> 00:01:06,000\n<i>Compare</i> 1 < x > 2')})
  await page.getByRole('button',{name:'导入字幕'}).click()
  const study = page.getByRole('region',{name:'字幕学习'})
  const active = study.locator('[aria-current=time]')
  await expect(active).toContainText('Energy')
  await study.getByRole('button',{name:/允许加载/}).click()
  await expect(study.locator('iframe')).toHaveAttribute('src',/start=60&/)
  await expect(active).toContainText('Compare 1 < x > 2')
  await expect(study.getByRole('button',{name:/保存笔记/})).toContainText('00:01:02')
})

test('LocalVault records only timestamped notes that peers can replay', async ({page}) => {
  await page.goto('/')
  const path = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const {id} = await localRequest<{id:string}>('', 'POST', {subject:'Water', chapter:'Ocean'})
    const form = new FormData()
    form.set('media',JSON.stringify({name:'Lesson',source:'youtube:qwertyuiopA',start:0,
      cues:[{start:0,end:3,text:'Ocean'}]}))
    const doc = await localRequest<{id:string}>('/'+id+'/media','POST',form)
    return '/'+id+'/documents/'+doc.id+'/media'
  })
  const save = (text:string) => page.evaluate(async ({path,text}) => {
    const {localRequest} = await import('../src/localVault.ts')
    return localRequest<{notes:{text:string}[]}>(path,'POST',{page:1,time:1,text})
  },{path,text})
  const text = '🔍'.repeat(2000)
  for (const invalid of ['A\0B', '  ', text+'x']) await expect(save(invalid)).rejects.toThrow('请重新选择字幕')
  expect((await save(' '+text+' ')).notes.map(n => n.text)).toEqual([' '+text+' '])
})

test('LocalVault rejects malformed media before publishing a transcript', async ({page}) => {
  await page.goto('/')
  const root = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    return '/' + (await localRequest<{id:string}>('', 'POST', {subject:'Water', chapter:'Ocean'})).id
  })
  for (const invalid of [{source:['youtube:qwertyuiopA']}, {name:'Notes\u0000'}, {start:false}]) {
    await expect(page.evaluate(async ({root, invalid}) => {
      const { localRequest } = await import('../src/localVault.ts')
      const form = new FormData()
      form.set('media',JSON.stringify({name:'Lesson',source:'youtube:qwertyuiopA',start:0,
        cues:[{start:0,end:3,text:'Ocean'}],...invalid}))
      await localRequest(root + '/media','POST',form)
    },{root, invalid})).rejects.toThrow('Invalid media')
  }
  expect(await page.evaluate(async root => {
    const { localRequest } = await import('../src/localVault.ts')
    return localRequest(root + '/documents','GET')
  },root)).toEqual([])
})
