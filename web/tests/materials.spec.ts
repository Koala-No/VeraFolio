import { execFileSync } from 'node:child_process'
import { expect, test as base, type Route } from '@playwright/test'
import { chooseStudyMode, openStudyActions, openDataManagement, openPane, openRightTab, openSettings } from './nav'
import { lessons } from './formats'

const test = base.extend<{ space: string }>({
  space: async ({ request }, use) => {
    const result = await request.post('/api/spaces', { data: { subject: '资料测试', chapter: '循环队列' } })
    const { id } = await result.json()
    try {
      await use(id)
    } finally {
      await request.delete('/api/spaces/' + id)
    }
  },
})

test('a repeated citation retains the full page in the article and evidence pane', async ({
  page, request, space,
}) => {
  const chunk = '循环队列' + '资料段落'.repeat(99)
  const text = chunk + '中段' + chunk + '末段原文'
  const response = await request.post('/api/spaces/' + space + '/documents', {
    data: { name: '笔记', text },
  })
  const { id } = await response.json()
  await request.patch('/api/spaces/' + space + '/documents/' + id, {
    data: { chapter: '循环队列', topics: ['判空'], excluded_pages: [] },
  })
  await page.goto('/?space=' + space)
  await page.getByRole('button', { name: '回到原文' }).click()
  const citation = page.getByRole('region', { name: '原文出处' })
  await expect(citation.locator('p')).toHaveText(text)
  await expect(citation.locator('mark')).toHaveText(chunk)
  await openRightTab(page, 'AI 解析与图解')
  await expect(page.getByRole('tabpanel').getByRole('blockquote')).toBeVisible()
  await expect(page.getByRole('tabpanel').locator('blockquote')).toHaveText(text)
})

test('each external embedding request requires its own scoped preview and confirmation', async ({
  page, space,
}) => {
  const destination = { space_id: space, provider: 'https://embeddings.test/v1/', model: 'test-1024' }
  const sent: unknown[] = []
  for (const path of ['documents', 'search']) {
    await page.route('**/api/spaces/' + space + '/' + path, async route => {
      if (route.request().method() !== 'POST') return route.continue()
      const { embedding_consent, text, query } = route.request().postDataJSON()
      const preview = { ...destination, passages: query ? [query] : text.split('\n\n') }
      if (!embedding_consent) return route.fulfill({ status: 403, json: { preview } })
      sent.push(embedding_consent)
      await route.continue()
    })
  }
  await page.goto('/?space=' + space)
  await openPane(page, '资料与目录')
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.getByRole('button', { name: '导入资料' }).click()
  await materials.getByRole('button', { name: '粘贴文字' }).click()
  await materials.getByLabel('资料名称').fill('本地笔记')
  await materials.getByLabel('资料正文').fill('循环队列\n\n判满依据')
  const save = materials.getByRole('button', { name: '导入文字' })
  const preview = materials.getByRole('region', { name: '向量服务外发预览' })
  await save.click()
  await expect(preview).toContainText(destination.provider)
  await expect(preview).toContainText(destination.model)
  await expect(preview.locator('blockquote')).toHaveText(['循环队列', '判满依据'])
  await preview.getByRole('button', { name: '取消外发' }).click()
  await expect(preview).toHaveCount(0)
  expect(sent).toEqual([])
  await save.click()
  const confirm = preview.getByRole('button', { name: '仅授权本次请求' })
  await confirm.press('Enter')
  await expect(materials.getByRole('dialog')).toBeHidden()
  await expect(materials).toContainText('已导入')
  expect(sent).toEqual([{ ...destination, passages: ['循环队列', '判满依据'] }])
  await materials.getByRole('button', { name: '搜索资料' }).click()
  await materials.getByLabel('追问资料').fill('判满')
  await materials.getByRole('button', { name: '查原文' }).click()
  await expect(preview.locator('blockquote')).toHaveText(['判满'])
  expect(sent).toHaveLength(1)
  await confirm.click()
  await expect(materials.getByRole('region', { name: '资料原文出处' }).first()).toBeVisible()
  expect(sent[1]).toEqual({ ...destination, passages: ['判满'] })
})

test('confirm personal questions from the current page and grade a mixed answer sheet', async ({
  page, request, space,
}) => {
  const path = '/api/spaces/' + space + '/documents'
  const { id } = await (await request.post(path, {
    data: { name: '课程讲义', text: '循环队列\n队尾指向下一写入位。' },
  })).json()
  await request.patch(path + '/' + id, {
    data: { chapter: '循环队列', topics: ['队长', '空队列判断'], excluded_pages: [] },
  })
  await page.goto('/?space=' + space)
  await page.getByText('从本页录入试题', { exact: true }).click({ timeout: 3000 })
  const form = page.getByRole('form', { name: '录入试题' })
  await expect(form).toContainText('课程讲义 · 第 1 页')
  const submit = form.getByRole('button', { name: '确认录入' })
  await form.getByLabel('所属考点').selectOption('队长')
  await form.getByLabel('题干').fill('front 为 0、rear 为 2 时有几个元素？')
  await form.getByLabel('四个选项').fill('1\n2\n3\n4')
  await form.getByLabel('标准答案').selectOption('B')
  await expect(submit).toBeDisabled()
  await form.getByRole('checkbox').check()
  await submit.click()
  await expect(form).toContainText('已录入')
  await form.getByLabel('题型').selectOption({ label: '判断题' })
  await form.getByLabel('所属考点').selectOption('空队列判断')
  await form.getByLabel('题干').fill('预留一格时，front 等于 rear 表示队满。')
  await form.getByLabel('标准答案').selectOption('×')
  await form.getByRole('checkbox').check()
  await submit.click()
  await expect(form.getByLabel('题干')).toHaveValue('')
  await chooseStudyMode(page, '直接测')
  const article = page.getByRole('article')
  await expect(article.getByText('个人题库', { exact: true })).toBeVisible()
  await expect(article.locator('legend')).toHaveText([
    '1. front 为 0、rear 为 2 时有几个元素？',
    '2. 预留一格时，front 等于 rear 表示队满。',
  ])
  await expect(article).not.toContainText('空队列判断')
  await page.getByLabel('批量作答').fill('B,√')
  await expect(article.getByRole('radio', { name: '√' })).toBeChecked()
  await expect(page.getByRole('status')).toContainText('已保存')
  await page.getByRole('button', { name: '回到讲解' }).click()
  await expect(article).toContainText('尚未交卷')
  await expect(article).not.toContainText('从本页录入试题')
  await openPane(page, '资料与目录')
  await page.getByRole('button', { name: /课程讲义/ }).click()
  await expect(page.getByLabel('考点草稿')).toHaveCount(0)
  await openPane(page, '学习主区')
  await page.getByRole('button', { name: '继续本章测验' }).click()
  await expect(page.getByLabel('批量作答')).toHaveValue('B,√')
  await page.getByRole('button', { name: '确认交卷' }).click()
  const summary = page.getByRole('region', { name: '交卷摘要' })
  await expect(summary).toContainText('答对 1 · 答错 1')
  await openPane(page, '学习主区')
  await expect(article).toContainText('标准答案 B · 2')
  await expect(article).toContainText('所选答案 √')
  await expect(article).toContainText('标准答案 ×')
  await expect(article).not.toContainText('undefined')
  await article.getByRole('button', { name: '提出异议' }).last().click()
  await article.getByLabel('更正答案').selectOption('√')
  await article.getByRole('button', { name: '确认更正' }).click()
  await expect(article).toContainText('答案更正记录')
  await openRightTab(page, '掌握进度')
  await expect(summary).toContainText('答对 2 · 答错 0')
})

test('personal practice remains open to review and dispute after returning to the reading card', async ({
  page, request, space,
}) => {
  const path = '/api/spaces/' + space
  const { id } = await (await request.post(path + '/documents', {
    data: { name: '课堂记录', text: '循环队列\n判空' },
  })).json()
  const prompt = '预留一格时，front 等于 rear 表示队空。'
  const posted = await request.post(path + '/questions', {
    data: {
      document_id: id, page: 1, topic: '判空', prompt, options: ['√', '×'], answer: '√', confirm: true,
    },
  })
  expect(posted.status()).toBe(201)
  await page.goto('/?space=' + space)
  await chooseStudyMode(page, '逐题练')
  const practice = page.getByRole('region', { name: '变式练习' })
  await expect(practice).toContainText('个人题库 · 已确认')
  await practice.getByRole('radio', { name: '×', exact: true }).check()
  await practice.getByRole('button', { name: '不确定' }).click()
  await expect(practice).toContainText('已选 ×?')
  await practice.getByRole('button', { name: '提交本题' }).click()
  await expect(practice).toContainText('答错')
  await expect(practice).not.toContainText('已查看解析')
  await expect(practice.getByText(/已知答案|结合原文核对/)).toHaveText(['录题时已知答案，本次作答不算独立通过。'])
  await openSettings(page)
  await page.getByLabel('界面语言').selectOption('en-US')
  await page.keyboard.press('Escape')
  await openPane(page, 'Study')
  const english = page.getByRole('region', { name: 'Variant practice' })
  await expect(english).toContainText(prompt)
  await expect(english.getByRole('status')).toContainText('You entered the answer key, so this attempt cannot count as an independent pass.')
  await expect(english.getByRole('status')).not.toContainText(/\p{Script=Han}/u)
  await openSettings(page)
  await page.getByLabel('Interface language').selectOption('zh-CN')
  await page.keyboard.press('Escape')
  await openPane(page, '学习主区')
  await chooseStudyMode(page, '先学后测')
  const expand = page.getByText('查看个人作答记录', { exact: true })
  await expand.click()
  const history = page.getByRole('region', { name: '个人作答记录' })
  await expect(history).toContainText(prompt)
  await expect(history).toContainText('待补')
  await history.getByRole('button', { name: '提出异议' }).click()
  await expect(history).toContainText('异议处理中')
  await page.reload()
  await expand.press('Enter')
  await history.getByRole('button', { name: '撤回异议' }).press('Enter')
  await expect(history).toContainText('答错')
  await history.getByRole('button', { name: '提出异议' }).click()
  await history.getByLabel('更正答案').selectOption('×')
  await history.getByRole('button', { name: '确认更正' }).click()
  await expect(history).toContainText('答对（不确定）')
  await expect(history).toContainText('待独立验证')
  await openDataManagement(page)
  await page.route(path, route => route.fulfill({ status: 503 }), { times: 1 })
  await page.getByRole('button', { name: '清空学习记录', exact: true }).click()
  await page.getByRole('button', { name: '永久删除学习记录' }).click()
  await page.getByRole('button', { name: '立即执行' }).click()
  await expect(page.getByText('已删除本空间的学习记录。')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(prompt, { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '重试刷新' }).click()
  await openPane(page, '学习主区')
  await expect(page.getByRole('article')).toContainText('循环队列')
  await expect(expand).toHaveCount(0)
})

test('paste a personal chapter, edit its topics and save exclusions in this space', async ({
  page,
  space,
}) => {
  await page.goto('/?space=' + space)
  await openPane(page, '资料与目录')
  const materials = page.getByRole('region', { name: '学习资料' })
  await expect(materials).toBeVisible()
  await materials.getByRole('button', { name: '导入资料' }).click()
  await expect(materials.getByRole('dialog')).toContainText('仅在本地检索')
  await materials.getByRole('button', { name: '粘贴文字' }).click()
  await materials.getByLabel('资料名称').fill('习题小结')
  await materials.getByLabel('资料正文').fill('序言\nrear 指向尾元素\n\n循环队列\nrear 指向下一个空位')
  await materials.getByRole('button', { name: '导入文字' }).click()
  await expect(materials).toContainText('习题小结')
  await materials.getByRole('button', { name: /习题小结/ }).click()
  await expect(materials).toContainText('共 2 页')
  await expect(materials.getByLabel('章节草稿')).toHaveValue('序言')
  await materials.getByLabel('章节草稿').fill('第三章')
  await materials.getByLabel('考点草稿').fill('队尾位置\n判满')
  await materials.getByLabel('排除第 1 页').check()
  await materials.getByRole('button', { name: '保存范围' }).press('Enter')
  await expect(materials).toContainText('已排除第 1 页')
  await page.reload()
  await openPane(page, '资料与目录')
  await materials.getByText('习题小结').click()
  await expect(materials.getByLabel('章节草稿')).toHaveValue('第三章')
  await expect(materials.getByLabel('考点草稿')).toHaveValue('队尾位置\n判满')
  await expect(materials.getByLabel('排除第 1 页')).toBeChecked()
})

test('upload a mixed PDF, correct a scan and retain typed text after a failed save', async ({
  page,
  space,
}) => {
  const buffer = execFileSync(
    'uv',
    [
      'run',
      '--locked',
      'python',
      '-c',
      `
import sys, pymupdf
with pymupdf.open() as pdf:
    pdf.new_page().insert_text((40, 40), "Queues")
    pdf.new_page()
    sys.stdout.buffer.write(pdf.tobytes())`,
    ],
    { cwd: '..' },
  )
  await page.goto('/?space=' + space)
  await openPane(page, '资料与目录')
  const materials = page.getByRole('region', { name: '学习资料' })
  const preview = { space_id: space, provider: 'https://embeddings.test/', model: 'test', passages: ['Queues'] }
  await page.route('**/documents/stream', route => route.fulfill({
    contentType: 'text/event-stream', body: 'event: approval\ndata: ' + JSON.stringify(preview) + '\n\n',
  }), { times: 1 })
  const chooser = page.waitForEvent('filechooser')
  await materials.getByRole('button', { name: '导入资料' }).click()
  await materials.getByRole('button', { name: '选择文件' }).click({ timeout: 3000 })
  await (await chooser).setFiles({ name: '讲义.pdf', mimeType: 'application/pdf', buffer })
  await expect(materials.getByRole('blockquote')).toHaveText('Queues')
  const accepted = page.waitForResponse('**/documents/stream')
  await materials.getByRole('button', { name: '仅授权本次请求' }).click()
  const response = await accepted
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toContain('text/event-stream')
  expect(await response.text()).toContain('event: ready')
  await expect(materials).toContainText('讲义.pdf')
  await expect(materials).toContainText('共 2 页')
  await expect(materials).toContainText('第 2 页未解析')
  const input = materials.getByLabel('补录第 2 页')
  await input.fill('队列采用先进先出规则')
  await page.route('**/pages/2', (route) => route.abort(), { times: 1 })
  const submit = materials.getByRole('button', { name: '保存补录' })
  await submit.click()
  await expect(materials.getByRole('alert')).toContainText('尚未保存')
  await expect(input).toHaveValue('队列采用先进先出规则')
  await submit.press('Enter')
  await expect(materials).toContainText('全部已解析')
  await expect(input).toHaveCount(0)
  await expect(materials.getByRole('alert')).toHaveCount(0)
})

test('a new Hub source supports reading and a practice check before a question bank exists', async ({ page, space }) => {
  await page.goto('/?space=' + space)
  await openPane(page, '资料与目录')
  const materials = page.getByRole('region', { name: '学习资料' })
  await materials.locator('input[data-import]').setInputFiles(lessons()[1])
  await expect(materials.locator('[data-document]')).toContainText('1 幅插图')
  await materials.getByRole('button', { name: /lesson.pptx/ }).click()
  await materials.getByText('进入精读').click()
  const article = page.getByRole('article', { name: '学习区' })
  await expect(article).toContainText('Diagram of tides')
  await expect(article.getByRole('img', { name: /Slide 1/ })).toBeVisible()
  await openRightTab(page, 'AI 解析与图解')
  const pane = page.getByRole('tabpanel', { name: 'AI 解析与图解' })
  await pane.getByText('查看原文出处 · 第 1 页').click()
  await expect(pane.getByRole('img', { name: /Slide 1/ })).toBeVisible()
  await openPane(page, '资料与目录')
  await materials.getByText('直接测验').click()
  await expect(article).toContainText('仅供练习')
  await expect(article).not.toContainText('Diagram of tides')
  await expect(pane.getByRole('img')).toHaveCount(0)
  await article.getByLabel('补全原文').fill('incorrect')
  await article.getByText('核对答案').click()
  await expect(article).toContainText('Diagram of tides')
})

test('Hub imports translate known failures and preserve an unfamiliar server diagnostic', async ({ page, space }) => {
  await page.goto('/?space=' + space)
  await openSettings(page)
  await page.getByLabel('界面语言').selectOption('en-US')
  await page.keyboard.press('Escape')
  await openPane(page, 'Sources')
  const materials = page.getByRole('region', { name: 'Study materials' })
  await materials.locator('input[data-import]').setInputFiles([
    { name: '空白.md', mimeType: 'text/markdown', buffer: Buffer.alloc(0) },
    { name: '课本.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('broken') },
  ])
  const failed = materials.locator('[data-stage=failed]')
  await expect(failed.getByRole('alert')).toHaveText([
    'Import failed (attempt 1) · Enter valid, nonempty text.',
    'Import failed (attempt 1) · Cannot read .xlsx. Check the file or export it again.',
  ])
  const diagnostic = '请提供非空的有效正文 (E42)'
  await page.route('**/documents/stream', route => route.fulfill({
    contentType: 'text/event-stream', body: 'event: failed\ndata: ' + JSON.stringify(diagnostic) + '\n\n',
  }), { times: 1 })
  await failed.first().getByRole('button', { name: 'Retry' }).click()
  await expect(failed.first().getByRole('alert')).toHaveText('Import failed (attempt 2) · ' + diagnostic)
})

test('an incomplete embedding preview cannot authorize an import', async ({ page, space }) => {
  await page.goto('/?space=' + space)
  await openPane(page, '资料与目录')
  const materials = page.getByRole('region', { name: '学习资料' })
  await page.route('**/documents/stream', route => route.fulfill({
    contentType: 'text/event-stream',
    body: 'event: approval\ndata: ' + JSON.stringify({ space_id: space, passages: ['Ocean'] }) + '\n\n',
  }))
  await materials.locator('input[data-import]').setInputFiles({
    name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('Ocean'),
  })
  await expect(materials.getByRole('alert')).toContainText('失败')
  await expect(materials.getByText('仅授权本次请求')).toHaveCount(0)
})

test('follow up inline and withdraw the citation as soon as its page is excluded', async ({
  page,
  request,
  space,
}, info) => {
  const passage = '循环队列长度为 (rear - front + N) mod N。'
  await request.post('/api/spaces/' + space + '/documents', {
    data: { name: '个人笔记', text: '长度公式\n' + passage + '\n尾注' },
  })
  await page.goto('/?space=' + space)
  await openPane(page, '资料与目录')
  await page.getByRole('button', { name: '搜索资料' }).press('Enter')
  const question = page.getByRole('textbox', { name: '追问资料' })
  await expect(question).toBeVisible()
  await question.fill('rear')
  await question.press('Enter')
  const citation = page.getByRole('region', { name: '资料原文出处' })
  await expect(citation).toContainText('个人笔记 · 第 1 页')
  await expect(citation.locator('mark')).toHaveText(passage)
  if (page.viewportSize()!.width === 360) {
    const formula = citation.locator('mark')
    await expect(formula).toHaveCSS('overflow-x', 'auto')
    await formula.focus()
    await expect(formula).toBeFocused()
  }
  await citation.getByText('查看整页').click()
  await expect(citation.getByText('尾注', { exact: false })).toBeVisible()
  await page.screenshot({ path: info.outputPath('citation.png') })
  await page.getByRole('button', { name: /个人笔记/ }).click()
  await page.getByLabel('排除第 1 页').check()
  await page.getByRole('button', { name: '保存范围' }).click()
  await expect(citation).toHaveCount(0)
  await expect(page.getByText('已排除第 1 页')).toBeVisible()
  await question.press('Enter')
  await expect(page.getByText('当前资料无法确认', { exact: false })).toBeVisible()
  await expect(page.locator('mark')).toHaveCount(0)
  expect(await page.getByRole('main').evaluate((main) => main.scrollWidth <= main.clientWidth)).toBe(true)
})

for (const action of ['delete', 'exclude']) {
  test(`a paused material quiz drops withdrawn questions offline after ${action}`, async ({
    page, request, space,
  }) => {
    const url = '/api/spaces/' + space
    const { id } = await (await request.post(url + '/documents', {
      data: { name: '私有讲义', text: '循环队列\n队头\n\n队尾位置' },
    })).json()
    const add = (number: number, prompt: string) => request.post(url + '/questions', {
      data: {
        document_id: id, page: number, topic: '队头', prompt, options: ['√', '×'], answer: '√', confirm: true,
      },
    })
    expect((await add(1, '已撤回的题目')).status()).toBe(201)
    if (action === 'exclude') expect((await add(2, '保留的题目')).status()).toBe(201)
    await page.goto('/?space=' + space)
    await chooseStudyMode(page, '直接测')
    const sheet = page.getByLabel('批量作答')
    await sheet.fill(action === 'delete' ? '√' : '√,×?')
    await expect(page.getByRole('status')).toContainText('已保存')
    await page.getByRole('button', { name: '回到讲解' }).click()
    await expect(page.getByRole('article')).toContainText('尚未交卷')
    await openPane(page, '资料与目录')
    const materials = page.getByRole('region', { name: '学习资料' })
    await materials.getByRole('button', { name: /私有讲义/ }).click()
    if (action === 'delete') {
      await page.route(url, route => route.fulfill({ status: 503 }), { times: 1 })
      await materials.getByRole('button', { name: '删除资料', exact: true }).click()
      await materials.getByRole('button', { name: '永久删除资料' }).click()
      await expect(page.getByRole('button', { name: '重试刷新' })).toBeVisible()
    } else {
      await materials.getByLabel('排除第 1 页').check({ timeout: 3000 })
      await materials.getByRole('button', { name: '保存范围' }).click()
      await expect(materials).toContainText('已保存')
    }
    await page.route('**/api/**', route => route.abort('internetdisconnected'))
    await page.reload()
    if (action === 'delete') {
      await expect(page.getByText('无法打开学习空间', { exact: false })).toBeVisible()
      await expect(sheet).toHaveCount(0)
    } else {
      await expect(sheet).toHaveValue('×?')
      await expect(page.getByRole('article')).toContainText('保留的题目')
    }
    await expect(page.getByText(/已撤回的题目/)).toHaveCount(0)
  })

  test(`withdraw stale sources on ${action} before a failed refresh and retry without losing drafts`, async ({
    page, request, space,
  }) => {
    const url = '/api/spaces/' + space
    const passage = '取模运算保证下标不越界。'
    await request.post(url + '/documents', { data: { name: 'A 笔记', text: '循环队列\n下标\n' + passage } })
    await request.post(url + '/documents', { data: { name: 'B 笔记', text: '循环队列\n队列先进先出。' } })
    await page.goto('/?space=' + space)
    const card = page.getByRole('article', { name: '学习区' })
    await expect(card).toContainText(passage)
    const question = page.getByLabel('向 AI 追问')
    await question.fill('取模运算')
    await page.getByRole('button', { name: '预览外发', exact: true }).click()
    await expect(page.getByRole('region', { name: '外发预览' })).toContainText(passage)
    await openRightTab(page, 'AI 解析与图解')
    const evidence = page.getByRole('tabpanel', { name: 'AI 解析与图解' })
    await expect(evidence).toContainText(passage)
    await openPane(page, '资料与目录')
    const materials = page.getByRole('region', { name: '学习资料' })
    await materials.getByRole('button', { name: /A 笔记/ }).click()
    await materials.getByRole('button', { name: '导入资料' }).click()
    await materials.getByRole('button', { name: '粘贴文字' }).click()
    const draft = materials.getByLabel('资料正文')
    await draft.fill('未导入的笔记')
    await page.keyboard.press('Escape')

    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    await page.route(url, async (route) => {
      await blocked
      await route.fulfill({ status: 503 })
    }, { times: 1 })
    const refresh = page.waitForRequest(url)
    if (action === 'delete') {
      await materials.getByRole('button', { name: '删除资料', exact: true }).click()
      await materials.getByRole('button', { name: '永久删除资料' }).click()
    } else {
      await materials.getByLabel('排除第 1 页').check()
      await materials.getByRole('button', { name: '保存范围' }).click()
    }
    await refresh
    try {
      await expect(page.getByText(passage, { exact: false })).toHaveCount(0)
    } finally {
      release()
    }
    const retry = page.getByRole('button', { name: '重试刷新' })
    await expect(retry).toBeVisible()
    await materials.getByRole('button', { name: '导入资料' }).click()
    await expect(draft).toHaveValue('未导入的笔记')
    await page.keyboard.press('Escape')
    await openRightTab(page, '记忆与同步')
    await expect(page.getByRole('region', { name: '待外发片段' })).toHaveCount(0)
    await openRightTab(page, 'AI 解析与图解')
    await expect(page.getByText(passage, { exact: false })).toHaveCount(0)
    const flashed = await page.evaluateHandle((text) => {
      let seen = false
      const observer = new MutationObserver(() => { seen ||= document.body.textContent!.includes(text) })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      return () => {
        observer.disconnect()
        return seen
      }
    }, passage)
    await retry.click()
    await expect(evidence).toContainText('队列先进先出。')
    expect(await flashed.evaluate((seen) => seen())).toBe(false)
    await openPane(page, '学习主区')
    await expect(card).toContainText('队列先进先出。')
    await expect(question).toHaveValue('取模运算')
    await expect(page.getByRole('region', { name: '外发预览' })).toHaveCount(0)
    await expect(page.getByText(passage, { exact: false })).toHaveCount(0)
  })
}

test('a late page turn cannot restore an excluded passage or its citation', async ({ page, request, space }) => {
  const url = '/api/spaces/' + space
  const first = '队列先进先出。'
  const excluded = '取模运算保证下标不越界。'
  await request.post(url + '/documents', {
    data: { name: '个人笔记', text: '循环队列\n' + first + '\n\n下标\n' + excluded },
  })
  await page.goto('/?space=' + space)
  const card = page.getByRole('article', { name: '学习区' })
  await expect(card).toContainText(first)
  let capture!: (route: Route) => void
  const turn = new Promise<Route>((resolve) => { capture = resolve })
  await page.route(url, capture, { times: 1 })
  await page.getByRole('button', { name: '下一张' }).click()
  const route = await turn
  const response = await route.fetch()
  expect(response.ok()).toBe(true)

  await openPane(page, '资料与目录')
  await page.getByRole('button', { name: '个人笔记 共 2 页' }).click()
  await page.getByLabel('排除第 2 页').check()
  await page.getByRole('button', { name: '保存范围' }).click()
  await expect(page.getByText('已保存。', { exact: true })).toBeVisible()
  await openStudyActions(page)
  const mode = page.getByRole('button', { name: '先学后测' })
  await expect(mode).toBeDisabled()
  await route.fulfill({ response })
  await expect(mode).toBeEnabled()
  await expect(page.getByText(excluded, { exact: false })).toHaveCount(0)
  await openPane(page, '学习主区')
  await expect(card).toContainText(first)
  await openRightTab(page, 'AI 解析与图解')
  await expect(page.getByRole('tabpanel', { name: 'AI 解析与图解' })).toContainText(first)
})

test('cancel or confirm permanent removal of the selected document and space', async ({
  page,
  request,
  space,
}) => {
  await request.post('/api/spaces/' + space + '/documents', {
    data: { name: '私人讲义', text: '尾指针位置' },
  })
  await page.goto('/?space=' + space)
  await openPane(page, '资料与目录')
  await page.getByRole('button', { name: /私人讲义/ }).click()
  const remove = page.getByRole('button', { name: '删除资料', exact: true })
  await expect(remove).toBeVisible()
  await remove.click()
  await page.getByRole('button', { name: '取消删除' }).click()
  await expect(page.getByText('私人讲义')).toBeVisible()
  await remove.press('Enter')
  await page.getByRole('button', { name: '永久删除资料' }).press('Enter')
  await expect(page.getByText('私人讲义')).toHaveCount(0)
  await expect(page.getByLabel('追问资料')).toHaveCount(0)
  await openDataManagement(page)
  await page.getByRole('button', { name: '删除当前空间', exact: true }).click()
  await expect(page.getByText(/资料测试.*循环队列.*无法撤销/)).toBeVisible()
  await page.getByRole('button', { name: '永久删除空间' }).click()
  await page.getByRole('button', { name: '立即执行' }).click()
  await expect(page.getByRole('banner')).toContainText('408')
  await page.goto('/?space=' + space)
  await expect(page.getByRole('alert')).toContainText('学习空间不存在')
})

test('an empty catalog still offers creation after the last space was deleted', async ({ page, request }) => {
  await page.route('**/api/spaces', (route) => route.fulfill({ json: [] }), { times: 1 })
  await page.goto('/')
  await page.getByRole('button', { name: '新建空间', exact: true }).click()
  await expect(page.getByLabel('学科名称')).toBeVisible()
  await page.getByLabel('学科名称').fill('新空间')
  await page.getByLabel('当前章节').fill('开篇')
  const created = page.waitForResponse(
    (response) => response.url().endsWith('/api/spaces') && response.status() === 201,
  )
  await page.getByRole('button', { name: '创建并进入' }).click()
  const { id } = await (await created).json()
  try {
    await expect(page.getByRole('banner')).toContainText('新空间')
    await openPane(page, '资料与目录')
    await expect(page.getByRole('region', { name: '学习资料' })).toBeVisible()
  } finally {
    await request.delete('/api/spaces/' + id)
  }
})

test('T07 · an interrupted answer can be retried and checked against the source', async ({
  page,
  request,
  space,
}, info) => {
  await request.post('/api/spaces/' + space + '/documents', {
    data: { name: '笔记', text: '循环队列\n队列长度可用下标差表示。\n仅供本地阅读' },
  })
  await page.goto('/?space=' + space)
  const tutor = page.getByRole('region', { name: 'AI 辅导' })
  const input = tutor.getByLabel('向 AI 追问')
  await input.fill('队列长度')
  await input.press('Enter')
  await expect(tutor.getByRole('status')).toContainText('正在生成，请稍候')
  await expect(tutor.getByRole('alert')).toContainText('模型服务中断')
  await expect(tutor.getByText('根据原文，')).toHaveCount(0)
  await expect(input).toHaveValue('队列长度')
  await input.press('Enter')
  await expect(tutor).toContainText('根据原文，队列长度可用下标差表示。')
  await expect(tutor.getByRole('alert')).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(tutor.getByRole('status')).toContainText('回答完成')
  const source = tutor.getByRole('button', { name: '回到原文' })
  await source.focus()
  await expect(source).toBeFocused()
  await page.keyboard.press('Enter')
  const evidence = tutor.getByRole('region', { name: '原文出处' })
  await expect(evidence).toContainText('笔记 · 第 1 页')
  await expect(evidence.locator('mark')).toHaveText('队列长度可用下标差表示。')
  await page.screenshot({ path: info.outputPath('tutor-retry.png') })
  await evidence.getByRole('button', { name: '收起原文' }).press('Enter')
  await expect(source).toBeFocused()
  await page.reload()
  await openRightTab(page, '记忆与同步')
  await expect(page.getByText('本空间已授权外发')).toBeVisible()
  await openPane(page, '学习主区')
  await input.fill('队列长度')
  await input.press('Enter')
  await expect(tutor.getByRole('button', { name: '取消生成' })).toBeVisible()
  await expect(input).toBeFocused()
  await expect(tutor.getByRole('status')).toContainText('回答完成')
  await expect(input).toBeFocused()
})

test('T01 · review the exact in-scope passages, then decline without granting access', async ({
  page,
  request,
  space,
}, info) => {
  const other = await request.post('/api/spaces', { data: { subject: '另一学科', chapter: '循环队列' } })
  const { id } = await other.json()
  const first = '队列长度可以用下标差表示。'
  const second = '队列长度公式 (rear - front + N) mod N。'
  const own = '/api/spaces/' + space + '/documents'
  try {
    await request.post('/api/spaces/' + id + '/documents', {
      data: { name: '讲义', text: '循环队列\n队列长度另一学科' },
    })
    const doc = await request.post(own, {
      data: { name: '讲义', text: '循环队列\n' + first + '\n仅本页备注\n\n队列长度排除页\n\n' + second },
    })
    await request.patch(own + '/' + (await doc.json()).id, {
      data: { chapter: '循环队列', topics: ['队列长度'], excluded_pages: [2] },
    })
    await page.goto('/?space=' + space)
    const question = page.getByRole('textbox', { name: '向 AI 追问' })
    await expect(question).toBeVisible()
    await question.fill('队列长度')
    await page.getByRole('button', { name: '预览外发', exact: true }).click()
    const preview = page.getByRole('region', { name: '外发预览' })
    await expect(preview).toBeFocused()
    await expect(preview).toContainText('本机演示（不联网）')
    await expect(preview).toContainText('verafolio-test')
    await expect(preview).toContainText('讲义 · 第 1 页')
    await expect(preview).toContainText('讲义 · 第 3 页')
    await expect(preview.locator('blockquote')).toHaveCount(2)
    expect(await preview.locator('blockquote').allTextContents()).toEqual(expect.arrayContaining([first, second]))
    await expect(preview).not.toContainText(/排除页|另一学科|仅本页备注/)
    await expect(preview).toContainText('无法收回')
    expect(await page.getByRole('main').evaluate((main) => main.scrollWidth <= main.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('consent-preview.png') })
    const passages = await preview.locator('blockquote').allTextContents()
    await openRightTab(page, '记忆与同步')
    const privacy = page.getByRole('tabpanel', { name: '记忆与同步' })
    const pending = privacy.getByRole('region', { name: '待外发片段' })
    await expect(pending).toContainText('本机演示（不联网）')
    await expect(pending).toContainText('verafolio-test')
    await expect(pending).toContainText('讲义 · 第 1 页')
    await expect(pending).toContainText('讲义 · 第 3 页')
    expect(await pending.locator('blockquote').allTextContents()).toEqual(passages)
    await expect(pending).not.toContainText(/排除页|另一学科|仅本页备注/)
    await expect(pending.getByRole('button')).toHaveCount(0)
    await openPane(page, '学习主区')
    await preview.getByRole('button', { name: '取消外发' }).press('Enter')
    await expect(preview).toHaveCount(0)
    await expect(question).toBeFocused()
    await expect(question).toHaveValue('队列长度')
    await openRightTab(page, '记忆与同步')
    await expect(pending).toHaveCount(0)
    await openPane(page, '学习主区')
    await page.getByRole('button', { name: '预览外发', exact: true }).click()
    await expect(preview).toBeFocused()
    await page.getByLabel('切换学习空间').selectOption(id)
    await expect(page.getByRole('banner')).toContainText('另一学科')
    await openRightTab(page, '记忆与同步')
    await expect(pending).toHaveCount(0)
    await expect(privacy).not.toContainText(first)
    await page.getByLabel('切换学习空间').selectOption(space)
    await expect(page.getByRole('banner')).toContainText('资料测试')
    await page.reload()
    await openRightTab(page, '记忆与同步')
    await expect(page.getByText('本空间尚未授权外发')).toBeVisible()
    await expect(page.getByRole('button', { name: '撤销外发授权' })).toHaveCount(0)
  } finally {
    await request.delete('/api/spaces/' + id)
  }
})

test('only the latest preview can be sent, and cancelling never revives its predecessor', async ({
  page, request, space,
}) => {
  await request.post('/api/spaces/' + space + '/documents', {
    data: { name: '笔记', text: '循环队列\n队列长度可用下标差表示。' },
  })
  await page.goto('/?space=' + space)
  await page.getByRole('button', { name: '生成本页变式' }).click()
  const review = page.getByRole('region', { name: '外发预览' })
  const pending = page.getByRole('region', { name: '待外发片段' })
  await expect(review).toContainText('生成变式')
  await openRightTab(page, '记忆与同步')
  await expect(pending).toContainText('生成变式')
  await openPane(page, '学习主区')
  const question = page.getByLabel('向 AI 追问')
  await question.fill('队列长度')
  await page.getByRole('button', { name: '预览外发', exact: true }).click()
  await expect(page.getByRole('region', { name: 'AI 辅导' })).toContainText('问题 · 队列长度')
  await expect(review).toHaveCount(1)
  await expect(page.getByRole('button', { name: '授权并发送' })).toHaveCount(1)
  await openRightTab(page, '记忆与同步')
  await expect(pending).toHaveCount(1)
  await expect(pending).toContainText('问题 · 队列长度')
  await expect(pending).not.toContainText('生成变式')
  await openPane(page, '学习主区')
  await review.getByRole('button', { name: '取消外发' }).click()
  await expect(question).toBeFocused()
  await expect(review).toHaveCount(0)
  await expect(page.getByRole('button', { name: '授权并发送' })).toHaveCount(0)
  await openRightTab(page, '记忆与同步')
  await expect(pending).toHaveCount(0)
})

test('cancel a slow answer from the keyboard and revoke consent without losing local search', async ({
  page,
  request,
  space,
}, info) => {
  await request.post('/api/spaces/' + space + '/documents', {
    data: { name: '笔记', text: '循环队列\n空位判定需要核对约定。' },
  })
  await page.goto('/?space=' + space)
  const tutor = page.getByRole('region', { name: 'AI 辅导' })
  const input = tutor.getByLabel('向 AI 追问')
  const send = tutor.getByRole('button', { name: /^(授权并发送|确认发送)$/ })
  await input.fill('空位判定')
  await page.getByRole('button', { name: '预览外发', exact: true }).click()
  const dark = info.project.use.colorScheme === 'dark'
  await expect(send).toHaveText('授权并发送')
  await expect(send).toHaveCSS('color', dark ? 'rgb(24, 37, 67)' : 'rgb(255, 255, 255)')
  await expect(send).toHaveCSS('background-color', dark ? 'rgb(145, 180, 255)' : 'rgb(37, 99, 235)')
  await send.press('Enter')
  await expect(tutor.getByRole('status')).toContainText('正在生成')
  const cancel = tutor.getByRole('button', { name: '取消生成' })
  await expect(cancel).toBeFocused()
  await cancel.press('Enter')
  await expect(tutor.getByRole('status')).toContainText('已取消生成')
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('空位判定')
  await expect(tutor.getByRole('region', { name: 'AI 回答' })).toHaveCount(0)
  await page.getByRole('button', { name: '预览外发', exact: true }).click()
  await expect(send).toHaveText('确认发送')
  await expect(send).toHaveCSS('color', dark ? 'rgb(24, 37, 67)' : 'rgb(255, 255, 255)')
  await expect(send).toHaveCSS('background-color', dark ? 'rgb(145, 180, 255)' : 'rgb(37, 99, 235)')
  await send.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('confirm-preview.png') })
  await openRightTab(page, '记忆与同步')
  await page.getByRole('button', { name: '撤销外发授权' }).press('Enter')
  await expect(page.getByText('本空间尚未授权外发')).toBeVisible()
  await openPane(page, '学习主区')
  await expect(tutor.getByRole('button', { name: '确认发送' })).toHaveCount(0)
  await page.reload()
  await openRightTab(page, '记忆与同步')
  await expect(page.getByText('本空间尚未授权外发')).toBeVisible()
  await openPane(page, '资料与目录')
  await page.getByRole('button', { name: '搜索资料' }).click()
  await page.getByLabel('追问资料').fill('空位判定')
  await page.getByRole('button', { name: '查原文' }).click()
  await expect(page.getByRole('region', { name: '资料原文出处' })).toContainText('空位判定需要核对约定。')
})

test('generate a practice-only variant from a personal card, pause and resume with the same pick', async ({
  page,
  request,
  space,
}, info) => {
  await request.post('/api/spaces/' + space + '/documents', {
    data: { name: '个人笔记', text: '循环队列\n取模运算保证下标不越界。\n\n下一页的讲义' },
  })
  await page.goto('/?space=' + space)
  const generate = page.getByRole('button', { name: '生成本页变式' })
  await expect(generate).toBeVisible()
  await generate.press('Enter')
  const review = page.getByRole('region', { name: '外发预览' })
  await expect(review).toContainText('生成变式')
  await expect(review).toContainText('个人笔记 · 第 1 页')
  await expect(review).toContainText('取模运算保证下标不越界。')
  await expect(review).not.toContainText('下一页的讲义')
  await review.getByRole('button', { name: '授权并发送' }).press('Enter')
  await expect(page.getByRole('button', { name: '取消生成' })).toBeVisible()
  const card = page.getByRole('region', { name: '变式练习' })
  await expect(card).toContainText('根据原文，以下哪项与资料一致？', { timeout: 9000 })
  await expect(card).toContainText('待核验 · 仅供练习')
  await expect(card).not.toContainText('参考答案')
  await card.getByRole('button', { name: '提示 1' }).press('Enter')
  await expect(card).toContainText('第 1 步')
  await card.getByRole('radio').first().press('Space')
  await expect(card).toContainText('已保存')
  await card.getByRole('button', { name: '返回资料' }).press('Enter')
  const resume = page.getByRole('button', { name: '继续本页练习' })
  await expect(resume).toBeFocused()
  await expect(page.getByRole('article')).toContainText('取模运算保证下标不越界。')
  const ask = page.getByLabel('向 AI 追问')
  await ask.fill('取模运算')
  await page.getByRole('button', { name: '预览外发', exact: true }).click()
  await expect(review).toContainText('取模运算保证下标不越界。')
  await review.getByRole('button', { name: '取消外发' }).press('Enter')
  await resume.press('Enter')
  await expect(card.getByRole('radio').first()).toBeChecked()
  await expect(card).toContainText('第 1 步')
  await page.reload()
  await expect(card.getByRole('radio').first()).toBeChecked()
  await card.getByRole('button', { name: '提交本题' }).press('Enter')
  await expect(card).toContainText('参考答案 A')
  await expect(card).not.toContainText(/标准答案|复测通过|暂时掌握/)
  await card.getByRole('button', { name: '回到原文' }).press('Enter')
  await expect(card.locator('mark')).toContainText('取模运算保证下标不越界。')
  expect(await page.getByRole('main').evaluate((main) => main.scrollWidth <= main.clientWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath('personal-variant.png') })
})
