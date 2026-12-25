import { test, expect, type Page, type Locator } from '@playwright/test'
import { pick, openPane, openSettings, openStudyActions, openStudyTool } from './nav'

const notes = '定义：速度是位移随时间的变化率。约定：向东为正。公式 v=s/t。注意 t 不能为零。再看 v=s/t。'

async function reading(page: Page, content = notes + '\n\n另一页的内容。') {
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await openStudyActions(page)
  await button('新建空间').click()
  await page.getByLabel('学科名称').fill('物理')
  await page.getByLabel('当前章节').fill('运动')
  await button('创建并进入').click()
  await expect(page.getByRole('heading', { name: '运动' })).toBeVisible()
  await openPane(page, '资料与目录')
  await button('导入资料').click()
  await button('粘贴文字').click()
  await page.getByLabel('资料名称').fill('运动讲义')
  await page.getByLabel('资料正文').fill(content)
  await button('导入文字').click()
  await expect(page.getByText('已导入，请核对学习范围。')).toBeVisible()
  await openPane(page, '学习主区')
  return button
}

async function selectFormula(passage: Locator) {
  await passage.evaluate(el => {
    const start = el.textContent!.lastIndexOf('v=s/t')
    window.getSelection()!.setBaseAndExtent(el.firstChild!, start, el.firstChild!, start + 5)
  })
}

test('line revisions wait for acceptance through discussion and preserve source quotes', async ({ page }, info) => {
  const sent: string[] = []
  const changed = '定义：速度是位移对时间的变化率。'
  const notes: string[] = []
  const expanded = changed + '测量条件。'.repeat(115) + '最后一行。'
  await page.route('https://notes.example/**', route => {
    const messages = route.request().postDataJSON().messages
    if (messages[0].content !== 'Reply OK') sent.push(JSON.parse(messages[1].content).quote)
    if (messages[0].content !== 'Reply OK') notes.push(JSON.parse(messages[1].content).note)
    // A revision that still ends early after both automatic continuations must never become a proposal.
    if (sent.length >= 5 && sent.length <= 7) {
      if (sent.length > 5) expect(messages.at(-1).content).toBe('Continue without repeating.')
      return route.fulfill({json:{choices:[{message:{content:'截断的改写'},finish_reason:'length'}]}})
    }
    const content = sent.length === 2 ? '这样能突出变化率。' : [3,4].includes(sent.length) ? expanded : changed
    return route.fulfill({ json: { choices: [{ message: { content: '<think>private</think>' + content + '<think>hidden' } }] } })
  })
  const button = await reading(page)
  await openSettings(page)
  const panel = page.getByRole('region', { name: '个人设置' })
  await panel.getByText('模型与检索', { exact: true }).click()
  await panel.getByLabel('服务地址').fill('https://notes.example/v1')
  await panel.getByLabel('主模型').fill('large')
  await panel.getByLabel('任务模型').fill('quick')
  await button('检查并保存').click()
  await expect(panel).toContainText('连接成功，已保存。')
  await button('关闭设置').click()
  await openStudyTool(page, '资料信息汇总')
  await button('按大纲生成').click()
  const summary = page.getByRole('region', { name: '资料信息汇总' })
  async function editElsewhere(index: number, after: string) {
    await page.evaluate(async ({index,after})=>{
      const {localRequest} = await import('../src/localVault.ts')
      const path = '/' + new URL(location.href).pathname.split('/')[2] + '/study'
      const {sections:[section]} = await localRequest<import('../src/study').StudySummary>(path,'GET')
      const {start,note,text} = section.blocks[index]
      await localRequest(path,'PATCH',{id:section.id,fingerprint:section.fingerprint,start,before:note ?? text,after})
      window.dispatchEvent(new Event('visibilitychange'))
    },{index,after})
    await expect(summary.getByText(after,{exact:true})).toBeVisible()
  }
  await expect(summary.getByRole('heading',{ name:'运动讲义 · 第 1 页' })).toBeVisible()
  const original = '定义：速度是位移随时间的变化率。'
  const start = summary.getByRole('button', { name: '讨论本段', exact: true }).first()
  await expect(start).toBeVisible()
  await start.click()
  const apply = button('接受修改')
  await button('预览改写请求').click()
  expect(sent).toEqual([])
  await button('仅发送本次').click()
  const review = summary.getByRole('region', { name: '待确认修改' })
  await expect(review).toBeVisible()
  await expect(review).not.toContainText(/private|hidden/)
  await expect(review.locator('del')).toHaveText('随')
  await expect(review.locator('ins')).toHaveText('对')
  await review.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('review.png') })
  await button('继续讨论').click()
  await editElsewhere(1,'约定：正东方向为正。')
  await expect(review).toBeVisible()
  await expect(summary.getByLabel('段落追问')).toHaveValue('请解释这项改写的理由。')
  await button('发送给 AI').click()
  await expect(summary).toContainText('这样能突出变化率。')
  await expect(apply).toBeVisible()
  await button('拒绝修改').click()
  await expect(review).toHaveCount(0)
  await expect(summary.getByText(original, { exact: true }).first()).toBeVisible()
  await button('预览改写请求').click()
  await button('仅发送本次').click()
  await apply.click()
  await expect(review).toHaveCount(0)
  expect(sent).toEqual([original, original, original])
  await page.reload()
  await openStudyTool(page, '资料信息汇总')
  await expect(summary.getByText(expanded, { exact:true })).toBeVisible()
  await start.click()
  await button('预览改写请求').click()
  await expect(summary.getByText(expanded, { exact:true })).toHaveCount(2)
  await button('仅发送本次').click()
  await expect(summary).toContainText('建议与本段相同。')
  expect(notes).toEqual([undefined, changed, undefined, expanded])
  await button('预览改写请求').click()
  await button('仅发送本次').click()
  await expect(summary.getByRole('alert')).toContainText('重试')
  await expect(review).toHaveCount(0)
  await expect(summary).not.toContainText('截断的改写')
  expect(sent).toHaveLength(7)
  await summary.getByRole('button', { name: '回到原文' }).first().click()
  await expect(summary.locator('mark')).toHaveText(original)
  await button('预览改写请求').click()
  await button('仅发送本次').click()
  await expect(review).toBeVisible()
  await editElsewhere(0,'定义：速度描述位移的变化。')
  await expect(review).toHaveCount(0)
  await expect(apply).toHaveCount(0)
})

test('a selection stays silent until read aloud, and stop cancels playback', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class {
      constructor(readonly text: string) {}
    } })
    speechSynthesis.getVoices = () => [{ lang: 'zh-CN', localService: false }] as SpeechSynthesisVoice[]
    speechSynthesis.speak = value => { document.title = value.voice?.localService ? value.text : 'Remote' }
    speechSynthesis.cancel = () => { document.title = 'Stopped' }
  })
  const button = await reading(page)
  const before = await page.title()
  await selectFormula(page.getByRole('article').getByText(notes))
  await expect(button('微追问')).toBeVisible()
  await expect(page).toHaveTitle(before)
  await button('朗读').click()
  await expect(page).toHaveTitle(before)
  await expect(page.getByRole('alert')).toContainText('本地语音')
  await page.evaluate(() => {
    speechSynthesis.getVoices = () => [{ lang: 'zh-CN', localService: true }] as SpeechSynthesisVoice[]
    speechSynthesis.dispatchEvent(new Event('voiceschanged'))
  })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await button('朗读').click()
  await expect(page).toHaveTitle('v=s/t')
  await button('停止').click()
  await expect(page).toHaveTitle('Stopped')
})

test('Little Tutor keeps repeated formulas in separate local threads after reload', async ({ page }) => {
  const button = await reading(page)
  const passage = page.getByRole('article').getByText(notes, { exact: true })
  const thread = page.getByRole('region', { name: '划词微追问' })
  await selectFormula(passage)
  await button('微追问').click()
  await thread.getByLabel('选段疑问').fill('时间可以为零吗？')
  await thread.getByRole('button', { name: '查本页' }).click()
  await expect(thread).toContainText('注意 t 不能为零。')
  await button('转闪卡').click()
  await expect(button('已转闪卡')).toBeVisible()
  await page.reload()
  await selectFormula(passage)
  await button('微追问').click()
  await expect(thread).toContainText('时间可以为零吗？')
  await expect(button('已转闪卡')).toBeVisible()
  await passage.evaluate(el => {
    const start = el.textContent!.indexOf('v=s/t')
    window.getSelection()!.setBaseAndExtent(el.firstChild!, start, el.firstChild!, start + 5)
  })
  await button('微追问').click()
  await expect(thread.getByLabel('选段疑问')).toBeVisible()
  await expect(thread).not.toContainText('时间可以为零吗？')
  await expect(button('转闪卡')).toBeVisible()
})

test('summary compiles only approved units, then withdraws a stale section without losing the rest', async ({ page }) => {
  const button = await reading(page)
  await openStudyTool(page, '资料信息汇总')
  const summary = page.getByRole('region', { name: '资料信息汇总' })
  await expect(summary).not.toContainText('v=s/t')
  await summary.getByLabel('小节标题 1').fill('速度和方向')
  await button('按大纲生成').click()
  await expect(summary).toContainText('速度和方向')
  for (const kind of ['核心定义', '教材约定', '公式', '边界易错点']) await expect(summary).toContainText(kind)
  await selectFormula(summary.getByText('公式 v=s/t。', { exact: true }))
  await summary.getByRole('button', { name: '微追问' }).click()
  await expect(summary.getByRole('region', { name: '划词微追问' })).toContainText('v=s/t')
  await summary.getByRole('button', { name: '回到原文' }).first().click()
  await expect(summary.getByRole('region', { name: '原文出处' })).toContainText(notes)
  await page.reload()
  await openStudyTool(page, '资料信息汇总')
  await expect(summary).toContainText('速度和方向')
  await openPane(page, '资料与目录')
  const source = page.getByRole('button', { name: /运动讲义.*共 2 页/ })
  if (await source.getAttribute('aria-expanded') === 'false') await source.click()
  await page.getByLabel('排除第 1 页').check()
  await button('保存范围').click()
  await expect(page.getByText('已排除第 1 页')).toBeVisible()
  await openPane(page, '学习主区')
  await expect(summary).toContainText('来源已变化')
  await expect(summary).not.toContainText('v=s/t')
  await button('刷新小节').click()
  await expect(summary).not.toContainText('速度和方向')
  await expect(summary).toContainText('另一页的内容。')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
})

test('a micro question sends only the selected quote and latest query in one click', async ({ page }) => {
  const sent: string[] = []
  await page.route('https://micro.example/**', route => {
    const messages = route.request().postDataJSON().messages
    if (messages[0].content !== 'Reply OK') sent.push(messages[1].content)
    return route.fulfill({ json: { choices: [{ message: { content: 'Time cannot be zero.' } }] } })
  })
  const button = await reading(page)
  await openSettings(page)
  const panel = page.getByRole('region', { name: '个人设置' })
  await pick(panel.getByLabel('模型输出语言'), 'en-US')
  await panel.getByText('模型与检索', { exact: true }).click()
  await panel.getByLabel('服务地址').fill('https://micro.example/v1')
  await panel.getByLabel('主模型').fill('large')
  await panel.getByLabel('任务模型').fill('quick')
  await button('检查并保存').click()
  await expect(panel).toContainText('连接成功，已保存。')
  await button('关闭设置').click()
  await openPane(page, '学习主区')
  await selectFormula(page.getByRole('article').getByText(notes))
  await button('微追问').click()
  const thread = page.getByRole('region', { name: '划词微追问' })
  await thread.getByLabel('选段疑问').fill('Which values of t?')
  await button('预览选段外发').click()
  await expect(thread).toContainText('https://micro.example/v1')
  await expect(thread).toContainText('large')
  await thread.getByLabel('选段疑问').fill('Can t be zero?')
  await expect(button('仅发送本次')).toHaveCount(0)
  await button('查本页').click()
  await expect(thread.getByText('本页摘录')).toBeVisible()
  expect(sent).toEqual([])
  await thread.getByLabel('选段疑问').fill('Can t be zero?')
  await button('发送给 AI').click()
  await expect(thread).toContainText('Time cannot be zero.')
  expect(sent.map(body => JSON.parse(body))).toEqual([{ query: 'Can t be zero?', quote: 'v=s/t' }])
  await page.reload()
  await selectFormula(page.getByRole('article').getByText(notes))
  await button('微追问').click()
  await expect(thread).toContainText('Time cannot be zero.')
  expect(sent).toHaveLength(1)
})

for (const prefix of ['verafolio', 'openmind'])
test(prefix + ' widget preserves the following selection offset and renders in the approved summary', async ({ page }) => {
  const widget = '<label>速度<input type="range"></label><button type="reset">重置</button>'
  const button = await reading(page, '🛰️ 位移\n```' + prefix + '-html\n' + widget + '\n```\n公式 v=s/t。')
  await selectFormula(page.getByRole('article').getByText('公式 v=s/t。'))
  await button('转闪卡').click()
  await expect(button('已转闪卡')).toBeVisible()
  await openStudyTool(page, '资料信息汇总')
  await button('按大纲生成').click()
  const summary = page.getByRole('region', { name: '资料信息汇总' })
  await expect(summary.locator('iframe[title="Interactive HTML"]')).toHaveAttribute('sandbox', 'allow-scripts')
  await selectFormula(summary.getByText('公式 v=s/t。', { exact: true }))
  await summary.getByRole('button', { name: '微追问' }).click()
  await expect(summary.getByRole('button', { name: '已转闪卡' })).toBeVisible()
})

test('LocalVault gates summary and quote records by scope, source fingerprint, space and pending quiz', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const module = '/src/localVault.ts'
    const { localRequest } = await import(module) as typeof import('../src/localVault')
    const create = () => localRequest<{ id: string }>('', 'POST', { subject: 'A', chapter: 'B' })
    const root = '/' + (await create()).id
    const other = '/' + (await create()).id
    const doc = await localRequest<{ id: string }>(root + '/documents', 'POST', { name: 'A', text: '速度 v=s/t。' })
    const path = root + '/study'
    const { outline } = await localRequest<import('../src/study').StudySummary>(path, 'GET')
    await localRequest(path, 'PUT', { outline })
    const { fingerprint, document_id, unit_index } = outline[0]
    const anchor = { fingerprint, document_id, unit_index, quote: 'v=s/t', field: 'source', start: 3 }
    const denied = (p: Promise<unknown>) => p.then(() => false, () => true)
    const snapshot = await Promise.all([
      denied(localRequest(path, 'PUT', { outline: [{ ...outline[0], fingerprint: '0'.repeat(64) }] })),
      denied(localRequest(other + '/study/selection', 'POST', { anchor })),
      denied(localRequest(path + '/selection', 'POST', { anchor: { ...anchor, start: 0 } })),
    ])
    const revise = (chapter: string) => localRequest(root + '/documents/' + doc.id, 'PATCH',
      { excluded_pages: [], chapter, topics: ['C'] })
    await revise('other')
    const removed = await localRequest<import('../src/study').StudySummary>(path, 'GET')
    await revise('B')
    await localRequest(root, 'PATCH', { study_mode: 'direct_test' })
    return {
      snapshot, stale: removed.sections[0].stale, active: removed.outline.length,
      quiz: await denied(localRequest(path, 'GET')),
      quote: await denied(localRequest(path + '/selection', 'POST', { anchor })),
    }
  })
  expect(result).toEqual({ snapshot: [true, true, true], stale: true, active: 0, quiz: true, quote: true })
})

test('synced demo formulas retain their threads and flashcards as imported pages change', async ({ page, browser }) => {
  await page.goto('/')
  const path = '/src/localVault.ts'
  const seed = await page.evaluate(async path => {
    const { localRequest: run } = await import(path)
    const [{ id }] = await run('', 'GET')
    const url = '/' + id + '/study'
    const { id: doc } = await run('/' + id + '/documents', 'POST', { name: 'Notes', text: 'Formula x=1.' })
    const { outline } = await run(url, 'GET')
    await run(url, 'PUT', { outline })
    const { fingerprint } = outline.find((o: { document_id: string; unit_index: number }) =>
      o.document_id === id && o.unit_index === 2)
    const anchor = { document_id: id, unit_index: 2, fingerprint, field: 'formula', start: 0, quote: 'rear' }
    await run(url + '/selection', 'POST', { anchor, query: '指向哪里？', flashcard: true })
    return { url, doc, anchor, archive: await run('/sync', 'GET') }
  }, path)
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const result = await peer.evaluate(async ({ path, seed: { url, doc, anchor, archive } }) => {
    const { localRequest: run } = await import(path)
    await run('/sync', 'PUT', archive)
    const { turns, saved } = await run(url + '/selection', 'POST', { anchor })
    const unit = archive.events.find((e: { entity_kind: string }) => e.entity_kind === 'units')
    const update = { ...unit, event_id: crypto.randomUUID(), hlc: [Date.now() + 1, 0],
      payload: { ...unit.payload, text: 'Formula x=2.' } }
    await run('/sync', 'PUT', { events: [update], blobs: {} })
    const section = (s: { document_id: string }) => s.document_id === doc
    const stale = (await run(url, 'GET')).sections.find(section)
    const refreshed = (await run(url, 'PATCH', { id: stale.id })).sections.find(section)
    return { saved, queries: turns.map((t: { query: string }) => t.query), stale, refreshed }
  }, { path, seed })
  await peer.close()
  expect(result.saved).toBe(true)
  expect(result.queries).toEqual(['指向哪里？'])
  expect(result.stale).toMatchObject({ stale: true, citation: null, blocks: [] })
  expect(result.refreshed.blocks[0].text).toBe('Formula x=2.')
})

test('summary and podcast quote the original prose even after a heading note is saved', async ({ page }) => {
  const title = '# 🧭 交互图示'
  const sentence = '在讲义或辅导回答中用以下代码块嵌入图示。'
  const body = [title, sentence + '下一句。', '## 公式', '公式 S = a²。'].join('\n')
  const button = await reading(page, body + '\n\n## 面积变化\n```verafolio-html\n<button>重置</button>\n```\n\n# 附录')
  await openStudyTool(page, '资料信息汇总')
  await button('按大纲生成').click()
  const summary = page.getByRole('region', { name: '资料信息汇总' })
  await expect(summary.getByText(sentence, { exact: true })).toBeVisible()
  await expect(summary.getByText('公式 S = a²。', { exact: true })).toBeVisible()
  await expect(summary.getByText('# 附录', { exact: true })).toBeVisible()
  await expect(summary.getByText(title, { exact: true })).toHaveCount(0)
  const note = '我给旧标题写的笔记'
  const first = await page.evaluate(async ({ title, note }) => {
    const { localRequest: run } = await import('../src/localVault.ts')
    const space = (await run<{ id: string; subject: string }[]>('', 'GET')).find(s => s.subject === '物理')!
    const path = '/' + space.id + '/study'
    const { sections: [{ id, fingerprint }] } = await run<import('../src/study').StudySummary>(path, 'GET')
    const edit = { id, fingerprint, start: 0, before: title, after: note }
    const { sections } = await run<import('../src/study').StudySummary>(path, 'PATCH', edit)
    const stale = await run(path, 'PATCH', edit).then(() => false, () => true)
    return { section: sections[0], stale }
  }, { title, note })
  expect(first.stale).toBe(true)
  expect(first.section.blocks).toEqual([
    { kind: 'excerpt', text: title, start: 0, note },
    { kind: 'excerpt', text: sentence, start: Array.from(title).length + 1 },
    { kind: 'formula', text: '公式 S = a²。', start: Array.from(body.split('公式 S')[0]).length },
  ])
  await page.reload()
  await openStudyTool(page, '资料信息汇总')
  await button('编辑大纲').click()
  await button('按大纲生成').click()
  await expect(summary.getByText(note)).toBeVisible()
  await expect(summary.getByText(sentence, { exact: true })).toBeVisible()
  await page.getByText('复习播客', { exact: true }).click()
  const podcast = page.getByRole('region', { name: '复习播客' })
  await expect(podcast.getByRole('textbox')).toHaveCount(1)
  await expect(podcast.getByLabel('引文 1')).toHaveValue(sentence)
  await button('生成双人脚本').click()
  await expect(podcast.getByRole('paragraph').filter({ hasText: sentence })).toHaveText(sentence)
})

test('long source lines still allow a shorter verbatim podcast quote', async ({ page }) => {
  const text = '测量时应保持方向不变，' + '采集数据'.repeat(150) + '。'
  const button = await reading(page, text)
  await openStudyTool(page, '资料信息汇总')
  await button('按大纲生成').click()
  await page.getByText('复习播客', { exact: true }).click({ timeout: 3000 })
  const podcast = page.getByRole('region', { name: '复习播客' })
  await expect(podcast.getByLabel('引文 1')).toHaveValue('测量时应保持方向不变')
  await podcast.getByLabel('引文 1').fill('保持方向不变')
  await button('生成双人脚本').click()
  await expect(podcast.getByRole('paragraph').filter({ hasText: '保持方向不变' })).toHaveText('保持方向不变')
})

test('podcast links to checked quotes and exports a script without audio tools', async ({page}, info) => {
  const button = await reading(page)
  await openStudyTool(page, '资料信息汇总')
  await button('按大纲生成').click()
  await page.getByText('复习播客', {exact:true}).click({timeout:3000})
  const podcast = page.getByRole('region', { name: '复习播客' })
  await podcast.getByLabel('引文 1').fill('错误摘录')
  await button('生成双人脚本').click()
  await expect(podcast.getByRole('alert')).toBeVisible()
  await podcast.getByLabel('引文 1').fill('定义：速度 是位移随时 间的变化率。')
  await button('生成双人脚本').click()
  await expect(podcast).toContainText('最后，能用《运动讲义 · 第 2 页》')
  await expect(podcast.getByRole('link')).toHaveText(['运动讲义 · 第 1 页', '运动讲义 · 第 2 页'])
  await button('修改引文').click()
  await podcast.getByRole('checkbox').last().uncheck()
  await button('生成双人脚本').click()
  await expect(podcast).toContainText('速度是位移随时间的变化率')
  await expect(podcast.getByText('另一页的内容。', {exact:true})).not.toBeVisible()
  await expect(podcast).toContainText('FFmpeg')
  await expect(podcast.getByRole('link')).toHaveAccessibleName('运动讲义 · 第 1 页')
  await podcast.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('podcast-zh.png')})
  const download = page.waitForEvent('download')
  await button('导出脚本').click()
  const file = await download
  expect(file.suggestedFilename()).toBe('review.txt')
  const script = await (await import('node:fs/promises')).readFile(await file.path(), 'utf8')
  expect(script.match(/\[运动讲义 · 第 1 页 · \d+\]/g)).toHaveLength(2)
  await page.emulateMedia({colorScheme:'dark'})
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await button('Close settings').click()
  await openPane(page,'Study')
  const english = page.getByRole('region', {name:'Review podcast'})
  await expect(english).toContainText('Export script')
  await english.scrollIntoViewIfNeeded()
  await page.screenshot({path:info.outputPath('podcast-en.png')})
  await english.getByRole('link', {name:'运动讲义 · Page 1'}).click()
  await expect(page.getByText('公式 v=s/t。', {exact:true}).first()).toBeInViewport()
})

test('LocalVault merges accepted paragraphs independently and rejects stale or excluded revisions', async ({page,browser})=>{
  await page.goto('/')
  const seed = await page.evaluate(async()=>{
    const {localRequest:run} = await import('../src/localVault.ts')
    const {id} = await run<{id:string}>('','POST',{subject:'Physics',chapter:'Motion'})
    const root = '/'+id
    const {id:doc} = await run<{id:string}>(root+'/documents','POST',{name:'Notes',text:'定义：速度。公式 v=s/t。'})
    const path = root+'/study'
    const {outline} = await run<import('../src/study').StudySummary>(path,'GET')
    const {sections:[section]} = await run<import('../src/study').StudySummary>(path,'PUT',{outline})
    const edits = section.blocks.map(({start,text},i)=>({id:section.id,start,fingerprint:section.fingerprint,before:text,after:['速度的定义','速度的公式'][i]}))
    return {archive:await run<import('../src/syncVault').Archive>('/sync','GET'),path,edits,doc:root+'/documents/'+doc}
  })
  const peer = await browser.newPage()
  await peer.goto(page.url())
  const other = await peer.evaluate(async ({archive,edits,path})=>{
    const {localRequest:run} = await import('../src/localVault.ts')
    await run('/sync','PUT',archive)
    await run(path,'PATCH',edits[1])
    return run<import('../src/syncVault').Archive>('/sync','GET')
  },seed)
  await peer.close()
  const result = await page.evaluate(async ({other,seed:{path,edits,doc}})=>{
    const {localRequest:run} = await import('../src/localVault.ts')
    await run(path,'PATCH',edits[0])
    const denied = (p:Promise<unknown>)=>p.then(()=>false,()=>true)
    const stale = await denied(run(path,'PATCH',edits[0]))
    await run('/sync','PUT',other)
    await run('/sync','PUT',other)
    const {outline} = await run<import('../src/study').StudySummary>(path,'GET')
    const saved = await run<import('../src/study').StudySummary>(path,'PUT',{outline})
    await run(doc,'PATCH',{excluded_pages:[1]})
    const excluded = await denied(run(path,'PATCH',{...edits[0],before:edits[0].after,after:'wrong'}))
    return {stale,excluded,saved,hidden:await run(path,'GET')}
  },{seed,other})
  expect(result.stale && result.excluded).toBe(true)
  expect(result.saved.sections[0].blocks).toMatchObject([{text:'定义：速度。',note:'速度的定义'},{text:'公式 v=s/t。',note:'速度的公式'}])
  expect(JSON.stringify(result.hidden)).not.toContain('速度的')
})
