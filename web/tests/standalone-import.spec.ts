import { expect, test, type Page } from '@playwright/test'
import { pick, openPane, openRightTab, openSettings, openStudyActions, openStudyTool } from './nav'
import { lessons } from './formats'

async function enter(page: Page) {
  await page.goto('/')
  await openStudyActions(page)
  await page.getByRole('button', { name: '新建空间' }).click()
  await page.getByLabel('学科名称').fill('地理')
  await page.getByLabel('当前章节').fill('潮汐')
  await page.getByRole('button', { name: '创建并进入' }).click()
  await expect(page.getByRole('heading', { name: '潮汐' })).toBeVisible()
  await openPane(page, '资料与目录')
}

test('pasting a chapter leaves the first reading step in view and keeps scope drafts on collapse', async ({ page }) => {
  await enter(page)
  const sources = page.getByRole('region', { name: '学习资料' })
  await sources.getByRole('button', { name: '导入资料' }).press('Enter')
  await sources.getByRole('button', { name: '粘贴文字' }).press('Enter')
  await sources.getByLabel('资料名称').fill('海岸地貌')
  await sources.getByLabel('资料正文').fill('海浪与潮汐\n\n沙滩的形成')
  await sources.getByRole('button', { name: '导入文字' }).press('Enter')
  await expect(sources.getByText('已导入，请核对学习范围。')).toBeVisible()
  const details = sources.getByRole('button', { name: '海岸地貌 共 2 页' })
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await expect(sources.getByLabel('章节草稿')).toBeHidden()
  await expect(sources.getByText(/就绪.*2 个单元/)).toBeHidden()
  await expect(sources.getByRole('button', { name: '进入精读' })).toBeInViewport({ ratio: 1 })
  await expect(page.getByRole('navigation', { name: '本章目录' }).getByRole('button').first()).toBeInViewport({ ratio: 1 })
  await details.press('Enter')
  await expect(sources.getByText(/就绪.*2 个单元/)).toBeVisible()
  const draft = sources.getByLabel('章节草稿')
  await draft.fill('海浪')
  await details.press('Enter')
  await expect(draft).toBeHidden()
  await details.press('Enter')
  await expect(draft).toHaveValue('海浪')
})

test('Markdown headings lead the outline and prose keeps its original selection anchors', async ({ page }) => {
  await enter(page)
  const source = '# 海岸 🌊\r\n\r\n## 潮汐\r\n\r\n- **Moon** and ocean\r\n- Tide heights\n\nCurrent\n\n## Waves\n\nWind'
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles({
    name: 'Coast.md', mimeType: 'text/markdown', buffer: Buffer.from(source),
  })
  const outline = page.getByRole('navigation', { name: '本章目录' })
  await expect(outline.getByRole('button')).toHaveCount(3)
  await expect(outline.getByRole('button').first()).toContainText('海岸 🌊')
  await expect(outline.getByRole('button').last()).toContainText('Waves')
  await materials.getByRole('button', { name: /Coast.md/ }).click()
  await expect(materials.getByLabel('阅读起点').locator('option').first()).toHaveText('第 1 页')
  await openPane(page, '学习主区')
  const study = page.getByRole('article', { name: '学习区' })
  await expect(study.getByRole('heading', { level: 1 })).toHaveText('海岸 🌊')
  await expect(study.getByRole('heading', { level: 2, name: '潮汐' })).toBeVisible()
  await expect(study.getByRole('listitem').first()).toHaveText('Moon and ocean', { useInnerText: true })
  await expect(study).not.toContainText(/#|\*\*/, { useInnerText: true })
  await study.getByRole('button', { name: '阅读设置', exact: true }).click()
  await study.getByLabel('字号').press('End')
  await expect(study.getByRole('listitem').first()).toHaveCSS('font-size', '24px')
  await study.getByRole('button', { name: '阅读设置', exact: true }).click()
  await study.getByRole('listitem').first().evaluate(item => {
    const text = item.lastChild!
    document.getSelection()!.setBaseAndExtent(text, 5, text, 10)
  })
  await study.getByRole('button', { name: '微追问' }).click()
  await expect(study.getByRole('region', { name: '划词微追问' }).getByRole('blockquote')).toHaveText('ocean')
  await study.getByRole('button', { name: '转闪卡' }).click()
  await expect(study.getByRole('button', { name: '已转闪卡' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(study.getByRole('group', { name: '选区操作' })).toHaveCount(0)
  await study.getByRole('button', { name: '回到原文' }).click()
  await expect(study.getByRole('region', { name: '原文出处' })).toContainText('# 海岸 🌊 ## 潮汐 - **Moon** and ocean')
  await study.getByRole('button', { name: '下一张' }).click()
  await expect(study).toContainText('Current')
})

test('Markdown code keeps blank lines and literal headings without loading external content', async ({ page }) => {
  await enter(page)
  const requests: string[] = []
  await page.route('https://private.invalid/**', route => {
    requests.push(route.request().url())
    return route.abort()
  })
  const code = '# comment\n\nprint(\'**literal**\')\n<img src="https://private.invalid/pixel">'
  const source = '# Notes\n\n```py\n' + code + '\n```\n\n~~~~\n~~~\n\n# Heading\n~~~~\n\nAfter'
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles({
    name: 'Notes.md', mimeType: 'text/markdown', buffer: Buffer.from(source),
  })
  await expect(materials.locator('[data-document]')).toContainText('3 个单元')
  await openPane(page, '学习主区')
  const study = page.getByRole('article', { name: '学习区' })
  await expect(study.locator('pre code')).toHaveJSProperty('textContent', code)
  await study.getByRole('button', { name: '下一张' }).click()
  await expect(study.locator('pre code')).toHaveJSProperty('textContent', '~~~\n\n# Heading')
  await study.getByRole('button', { name: '下一张' }).click()
  await expect(study).toContainText('After')
  expect(requests).toEqual([])
})

test('Markdown examples and links stay inert and readable after pasting', async ({ page }) => {
  await enter(page)
  const materials = page.getByRole('region', { name: '学习资料' })
  const example = '```verafolio-html\n<button data-prompt="Ask">Ask</button><button type="reset">Reset</button>\n```'
  const text = ['# **Coast** `wave`', '', '> Read `**literally**`', '3. [Details](https://private.invalid/notes)',
    '4. ![Wave](https://private.invalid/image)', '````md', example, '````', '', '## Active', '', example].join('\n')
  await materials.getByRole('button', { name: '导入资料' }).click()
  await materials.getByRole('button', { name: '粘贴文字' }).click()
  await materials.getByLabel('资料名称').fill('Coast.md')
  await materials.getByLabel('资料正文').fill(text)
  await materials.getByRole('button', { name: '导入文字' }).click()
  await expect(materials).toContainText('已导入')
  const document = await materials.locator('[data-document]').getAttribute('data-document')
  await openPane(page, '学习主区')
  const study = page.getByRole('article', { name: '学习区' })
  await expect(study.getByRole('heading', { level: 1 })).toHaveText('Coast wave')
  await expect(study.locator('pre code')).toHaveJSProperty('textContent', example)
  await expect(study.locator('blockquote code')).toHaveText('**literally**')
  await expect(study.locator('ol')).toHaveAttribute('start', '3')
  await expect(study.getByRole('listitem')).toHaveText(['Details', 'Wave'], { useInnerText: true })
  await expect(study.locator('iframe,img,a')).toHaveCount(0)
  expect(await study.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await study.getByRole('button', { name: '下一张' }).click()
  await expect(study.getByRole('heading', { level: 1 })).toHaveText('Active')
  await expect(study.locator('iframe[title="Interactive HTML"]')).toHaveAttribute('sandbox', 'allow-scripts')
  const url = new URL(page.url())
  url.searchParams.set('source', document + '/pages/2')
  await page.goto(url.href)
  await expect(study.getByRole('button', { name: '返回本章' })).toBeVisible()
  await expect(study.locator('iframe[title="Interactive HTML"]')).toHaveAttribute('sandbox', 'allow-scripts')
})

test('a multi-file import reports real stages and isolates retry and removal', async ({ page }) => {
  await enter(page)
  const stages = await page.evaluateHandle(() => {
    const seen = new Set<string>()
    new MutationObserver(records => {
      for (const record of records) {
        if (record.oldValue) seen.add(record.oldValue)
        for (const el of document.querySelectorAll('[data-stage]')) seen.add(el.getAttribute('data-stage')!)
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-stage'] })
    return seen
  })
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles([
    { name: 'bad.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('broken') },
    { name: 'good.md', mimeType: 'text/markdown', buffer: Buffer.from('海洋潮汐。\n\n月球引力。') },
  ], { timeout: 4000 })
  const source = materials.locator('[data-document]')
  await expect(source).toContainText('good.md')
  await expect(source).toContainText('2 个单元')
  await expect(source).toContainText('0 幅插图')
  await expect(source).toContainText('2 个索引块')
  const failed = materials.locator('[data-stage=failed]')
  await expect(failed).toContainText('bad.docx')
  await expect(failed.getByRole('alert')).toContainText('失败')
  expect(await stages.evaluate(seen => [...seen])).toEqual(expect.arrayContaining(
    ['reading', 'parsing', 'extracting', 'chunking', 'indexing', 'ready', 'failed'],
  ))
  await failed.getByRole('button', { name: '重试' }).click()
  await expect(failed).toContainText('第 2 次')
  await failed.getByRole('button', { name: '移除' }).click()
  await expect(failed).toHaveCount(0)
  await expect(source).toHaveCount(1)
  await source.getByRole('button', { name: /good.md/ }).click()
  await source.getByRole('button', { name: '直接测验' }).click()
  await expect(page.getByLabel('批量作答')).toBeVisible()
  await expect(page.locator('main')).not.toContainText('bad.docx')
})

test('a declined file never grants permission or blocks the next file', async ({ page }) => {
  await enter(page)
  const sent: string[] = []
  await page.route('https://vectors.example/**', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { result: { collections: [] } } })
    const { points } = route.request().postDataJSON()
    if (points) sent.push(points[0].id)
    return route.fulfill({ json: { result: points ? { status: 'completed' } : true } })
  })
  await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const spaces = await localRequest<{ id: string }[]>('', 'GET')
    await localRequest('/' + spaces.at(-1)!.id + '/retrieval', 'PUT', {
      provider: 'local', backend: 'qdrant', address: 'https://vectors.example', secret: 'synthetic',
    })
  })
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles(['Private notes', 'Public notes'].map(name => ({
    name: name + '.md', mimeType: 'text/markdown', buffer: Buffer.from(name),
  })))
  await expect(materials.getByRole('blockquote')).toHaveText('Private notes')
  await materials.getByText('取消外发').click()
  await expect(materials.getByRole('blockquote')).toHaveText('Public notes')
  expect(sent).toHaveLength(0)
  await materials.getByText('仅授权本次请求').click()
  await expect(materials.locator('[data-document]')).toContainText('Public notes.md')
  await expect(materials.locator('[data-stage=failed]')).toContainText('Private notes.md')
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  const cancelled = page.locator('[data-stage=failed]')
  await expect(cancelled.getByRole('alert')).toContainText('Sending cancelled.')
  await expect(cancelled).toContainText('Retry to review what will be sent.')
  await cancelled.getByRole('button', { name: 'Retry' }).press('Enter')
  await expect(page.getByRole('region', { name: 'Embedding request preview' }).getByRole('blockquote')).toHaveText('Private notes')
  expect(sent).toHaveLength(1)
})

test('a persisted textbook figure follows the cited unit and disappears on exclusion', async ({ page }) => {
  await enter(page)
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles(lessons()[0])
  await expect(materials.locator('[data-document]')).toContainText('1 幅插图')
  await page.reload()
  const article = page.getByRole('article', { name: '学习区' })
  const image = article.getByRole('img', { name: /lesson.docx/ })
  await expect(image).toHaveCount(1)
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(128)
  await article.getByRole('button', { name: '回到原文' }).click()
  await expect(article.getByRole('region', { name: '原文出处' }).getByRole('img')).toBeVisible()
  await openRightTab(page, 'AI 解析与图解')
  await expect(page.getByRole('tabpanel', { name: 'AI 解析与图解' }).getByRole('img')).toBeVisible()
  await openPane(page, '资料与目录')
  await materials.getByRole('button', { name: /lesson.docx/ }).click()
  await materials.getByLabel('排除第 1 页').check()
  await materials.getByRole('button', { name: '保存范围' }).click()
  await expect(materials).toContainText('已排除第 1 页')
  await openPane(page, '学习主区')
  await expect(article).toContainText('Moon and ocean')
  await expect(page.locator('img:not([src^="/brand/"])')).toHaveCount(0)
})

test('a slide label selects the exact reading and search anchor', async ({ page }) => {
  await enter(page)
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles(lessons()[1])
  await materials.getByRole('button', { name: /lesson.pptx/ }).click()
  await pick(materials.getByLabel('阅读起点'), { label: 'Slide 2' })
  await materials.getByText('进入精读').click()
  const article = page.getByRole('article', { name: '学习区' })
  await expect(article).toContainText('Moon and ocean')
  await article.getByRole('button', { name: '回到原文' }).click()
  await expect(article.getByRole('region', { name: '原文出处' })).toContainText('Slide 2')
  await openPane(page, '资料与目录')
  await materials.getByRole('button', { name: '搜索资料' }).click()
  await materials.getByLabel('追问资料').fill('Diagram')
  await materials.getByText('查原文').click()
  const hit = materials.getByRole('region', { name: '资料原文出处' }).first()
  await expect(hit).toContainText('Slide 1')
  await expect(hit.getByRole('img')).toBeVisible()
  await materials.getByLabel('排除 Slide 1').check()
  await materials.getByText('保存范围').click()
  await expect(hit).toHaveCount(0)
  await expect(materials).toContainText('已排除 Slide 1')
  await materials.getByText('直接测验').click()
  await expect(page.getByRole('article')).toContainText('Slide 2')
  await expect(page.getByRole('article')).not.toContainText('Slide 1')
})

test('a scan keeps its image but enters the index only after text confirmation', async ({ page }) => {
  await enter(page)
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles(lessons().at(-1)!)
  const source = materials.locator('[data-document]')
  await expect(source).toContainText('0 个索引块')
  await expect(source.getByText('直接测验')).toHaveCount(0)
  await expect(source.getByRole('img', { name: /tides.png/ })).toBeVisible()
  await source.getByLabel('补录第 1 页').fill('Moon and ocean')
  await source.getByText('保存补录').click()
  await expect(source).toContainText('1 个索引块')
  await source.getByText('进入精读').click()
  await expect(page.getByRole('article')).toContainText('Moon and ocean')
  await expect(page.getByRole('article').getByRole('img')).toBeVisible()
})

test('the quiz shortcut uses that source and keeps sibling indexes intact', async ({ page }) => {
  await enter(page)
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles(['Tides', 'Currents'].map(name => ({
    name: name + '.md', mimeType: 'text/markdown', buffer: Buffer.from(name + ' and the ocean'),
  })))
  const sources = materials.locator('[data-document]')
  await expect(sources).toHaveCount(2)
  await materials.getByRole('button', { name: /Currents.md/ }).click()
  await sources.filter({ hasText: 'Currents.md' }).getByText('直接测验').click()
  const article = page.getByRole('article')
  await expect(article).toContainText('Currents.md')
  await expect(article).not.toContainText('Tides.md')
  await page.getByRole('button', { name: '回到讲解' }).click()
  await openPane(page, '资料与目录')
  await expect(sources.filter({ hasText: 'Tides.md' })).toContainText('1 个索引块')
})

test('shared figures survive a sibling deletion but cannot be read through revoked anchors', async ({ page }) => {
  await page.goto('/')
  const [doc, deck] = lessons()
  const result = await page.evaluate(async files => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{ id: string }>('', 'POST', { subject: '海洋', chapter: '潮汐' })
    const path = '/' + id + '/documents'
    const documents = []
    for (const [name, encoded] of files) {
      const file = new File([Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0))], name)
      documents.push(await localRequest<import('../src/api').SourceDocument>(path + '/stream', 'POST', {
        file, stage: async () => {},
      }))
    }
    const [first, second] = documents.map(d => path + '/' + d.id)
    const image = '/pages/1/figures/' + documents[0].figure_hashes[0][0]
    const read = (doc: string) => localRequest<string>(doc + image, 'GET')
    const original = await read(first)
    await localRequest(first, 'DELETE')
    const deleted = await read(first).then(() => false, () => true)
    const retained = await read(second) === original
    await localRequest(second, 'PATCH', { excluded_pages: [1] })
    const excluded = await read(second).then(() => false, () => true)
    await localRequest(second, 'PATCH', { excluded_pages: [] })
    await localRequest('/' + id, 'PATCH', { study_mode: 'direct_test' })
    const blocked = await read(second).then(() => false, () => true)
    const catalog = await localRequest<import('../src/api').SourceDocument[]>(path, 'GET')
    return { deleted, retained, excluded, blocked, hashes: catalog[0].figure_hashes }
  }, [doc, deck].map(f => [f.name, f.buffer.toString('base64')]))
  expect(result).toEqual({ deleted: true, retained: true, excluded: true, blocked: true, hashes: [[], []] })
})

test('custom quiz offers only visible mind map nodes', async ({ page }) => {
  await enter(page)
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles({
    name: 'ocean.mm', mimeType: 'application/xml',
    buffer: Buffer.from('<map><node TEXT="Ocean"><node TEXT="Tides"/><node TEXT="Waves"/></node></map>'),
  })
  await materials.getByRole('button', { name: 'ocean.mm' }).click()
  await materials.getByLabel('排除 Node 3').check()
  await materials.getByText('保存范围').click()
  await expect(materials).toContainText('已排除 Node 3')
  await openStudyTool(page, '按需组卷')
  const topics = page.getByRole('group', { name: '考点', exact: true })
  await expect(topics.getByRole('checkbox', { name: 'Ocean / Tides' })).toBeChecked()
  await expect(topics.getByRole('checkbox', { name: 'Ocean / Waves' })).toHaveCount(0)
})

test('reading and quiz shortcuts require the document chapter in scope', async ({ page }) => {
  await enter(page)
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles({
    name: 'Waves.md', mimeType: 'text/markdown', buffer: Buffer.from('Wave speed'),
  })
  await materials.getByRole('button', { name: /Waves.md/ }).click()
  const chapter = materials.getByLabel('章节草稿')
  await chapter.fill('Waves')
  await materials.getByText('保存范围').click()
  await expect(materials).toContainText('请先将该资料所在章节加入学习范围。')
  await expect(materials.getByText('进入精读')).toHaveCount(0)
  await expect(materials.getByText('直接测验')).toHaveCount(0)
  await chapter.fill('潮汐')
  await materials.getByText('保存范围').click()
  await expect(materials.getByText('进入精读')).toBeVisible()
  await expect(materials.getByText('直接测验')).toBeVisible()
})
