import { expect, test, type Page } from '@playwright/test'
import type { BatchResult, Space, Workbench } from '../src/api'
import type { StudySummary } from '../src/study'
import { chooseStudyMode, openPane, openSettings, openStudyActions } from './nav'

async function notes(page: Page, text: string) {
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await openStudyActions(page)
  await button('新建空间').click()
  await page.getByLabel('学科名称').fill('Systems')
  await page.getByLabel('当前章节').fill('Recovery')
  await button('创建并进入').click()
  await expect(page.getByRole('heading', { name: 'Recovery' })).toBeVisible()
  await openPane(page, '资料与目录')
  await page.getByRole('button', { name: '导入资料' }).click()
  await button('粘贴文字').click()
  await page.getByLabel('资料名称').fill('Study notes')
  await page.getByLabel('资料正文').fill(text)
  await button('导入文字').click()
  await expect(page.getByText('已导入，请核对学习范围。')).toBeVisible()
  return button
}

async function english(page: Page) {
  await openSettings(page)
  await page.getByLabel('界面语言').selectOption('en-US')
  await page.keyboard.press('Escape')
  await openPane(page, 'Study')
}

test('switching the interface preserves the exact recall claim, draft and source', async ({ page }) => {
  const source = 'Record the last backup date.'
  const button = await notes(page, source)
  await chooseStudyMode(page, '直接测')
  const question = page.getByRole('article').getByRole('group').filter({ has: page.getByRole('radio') })
  const legend = question.locator('legend')
  await expect(legend).toHaveText('1. Study notes · 第 1 页 · 按原文，「Record the ____ backup date」的空格应填「last」吗？')
  const claim = await legend.innerText()
  const id = await question.getAttribute('id')
  expect(id).toMatch(/:1:recall$/)
  const key = '√'
  await question.getByRole('radio', { name: key }).check()
  await expect(page.getByRole('navigation', { name: '测验题号' })).toContainText('已保存')
  await english(page)
  await expect(question).toHaveAttribute('id', id!)
  await expect(legend).toHaveText(claim)
  await expect(question.getByRole('radio', { name: key })).toBeChecked()
  await expect(page.getByLabel('Batch answers')).toHaveValue(key)
  await button('Submit quiz').click()
  await expect(page.getByRole('region', { name: 'Submission summary' })).toContainText('Practice only 1')
  await openPane(page, 'Study')
  const review = page.getByRole('article', { name: 'Study area' })
  await expect(review).toContainText(claim.split(' · ').at(-1)!)
  await expect(review).toContainText(source)
  await expect(review).toContainText('Suggested answer ' + key)
})

test('LocalVault keeps mixed answers across single-page notes and reuses their claims in a scoped quiz', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<{id:string}>('', 'POST', {subject:'系统',chapter:'缓冲区'})
    const path = '/' + id
    for (const n of [2,3,4,5]) {
      await localRequest(path+'/documents','POST',{name:n+'.txt',text:`缓冲区能容纳 ${n} 个元素。`})
    }
    async function answers(action: import('../src/api').Action) {
      const {draft} = await localRequest<Workbench>(path,'PATCH',action)
      const {feedback} = await localRequest<BatchResult>(path+'/submissions','POST',{
        ...draft, sheet:'√,√,√,√', confirm_submission:true,
      })
      return feedback.map(item=>item!.answer)
    }
    return [
      await answers({study_mode:'direct_test'}),
      await answers({generate_quiz:{chapters:['缓冲区'],topics:['缓冲区'],count:4,output_language:'zh-CN'}}),
    ]
  })
  expect(result[0]).toEqual(['×','×','√','√'])
  expect(result[1]).toEqual(result[0])
})

test('source practice uses exact prose without code and does not become mastery evidence', async ({ page }) => {
  await page.goto('/')
  const passage = 'Record the last backup date.'
  const first = '# Recovery\n~~~html\n<style>p { color: red }</style>\n~~~\n' + passage
  const body = [
    first, '## Diagram\n```verafolio-svg\n<svg><title>Chart</title></svg>\n```',
    '````md\n```openmind-html\n<button>Reset</button>\n```\n````',
    '# Title alone', 'Store the copy separately.', '```js\nconst n = 1',
    '<style>\n.panel { color: blue }\n</style>\n<svg><title>Chart</title></svg>',
    '# Field notes\n![Photo](https://example.org/photo.jpg)\n- Keep a second copy.',
    '# 操作\n在讲义或辅导回答中用以下代码块嵌入图示。原文与外发预览仍保留源码。',
  ].join('\f')
  const result = await page.evaluate(async body => {
    const { localRequest } = await import('../src/localVault.ts')
    const { id } = await localRequest<Space>('', 'POST', { subject: 'Systems', chapter: 'Recovery' })
    const root = '/' + id
    const change = (action: import('../src/api').Action) => localRequest<Workbench>(root, 'PATCH', action)
    await localRequest(root + '/documents/stream', 'POST', { file: new File([body], 'Notes.md'), stage: async () => {} })
    const { questions, draft } = await change({ study_mode: 'direct_test' })
    const grade = await localRequest<BatchResult>(root + '/submissions', 'POST', {
      ...draft, sheet: questions.map(() => '√').join(','), confirm_submission: true,
    })
    return { questions, direct: grade.feedback[0], summary: grade.summary }
  }, body)
  expect(result.questions.map(q => q.id)).toEqual([
    expect.stringMatching(/:1:recall$/), expect.stringMatching(/:5:recall$/), expect.stringMatching(/:8:recall$/),
    expect.stringMatching(/:9:recall$/),
  ])
  expect(result.questions[2].prompt).toContain('Keep a ____')
  expect(result.questions[3].prompt).toContain('在讲义或辅导回答中用以下代码块嵌入____')
  expect(result.questions[0].prompt).toContain('Record the ____ backup date')
  expect(result.direct?.correct).toBeNull()
  expect(result.direct?.citation).toMatchObject({ page: 1, page_text: first, passage })
  expect(result.direct?.explanation).toBe(passage)
  expect(result.summary.counts).toEqual({unverified:4})
  expect(result.summary.queue).toEqual([])
  expect(Object.values(result.summary.mastery).every(state => state === 'unverified')).toBe(true)
})

test('custom quizzes and summaries skip raw markup without moving citations', async ({ page }) => {
  await page.goto('/')
  const run = <T>(path: string, method: string, body?: object) => page.evaluate(async args => {
    const { localRequest } = await import('../src/localVault.ts')
    return localRequest<T>(args.path, args.method, args.body)
  }, { path, method, body })
  const root = '/' + (await run<Space>('', 'POST', { subject: 'Systems', chapter: 'Recovery' })).id
  const raw = '<style>\n.panel { color: blue }\n</style>\n<svg><title>Chart</title></svg>'
  const sentence = '备份应保存在异地。', formula = '公式 $0 < x < 5$。'
  const widget = '```verafolio-html\n<style>p{color:red}</style><button>Reset</button>\n```'
  const body = "# 🧭 Recovery\r\n<ScRiPt type='module'>\r\nconst hidden = 19\r\n</script>\r\n" +
    '<svg><title>Hidden 3</title></svg>' + sentence + '<style>.bad{}</style>' + formula + '\r\n' + widget
  const doc = await run<{ id: string }>(root + '/documents', 'POST', { name: 'Guide.md', text: raw + '\f' + body })
  const path = root + '/documents/' + doc.id
  const request = { chapters: ['Recovery'], topics: ['Recovery'], count: 1, output_language: 'zh-CN' }
  await run(path, 'PATCH', { excluded_pages: [2] })
  await expect(run(root, 'PATCH', { generate_quiz: request })).rejects.toThrow(/只有 0 道题/)
  await run(path, 'PATCH', { excluded_pages: [] })
  const study = root + '/study'
  const { outline } = await run<StudySummary>(study, 'GET')
  const { sections: [first, second] } = await run<StudySummary>(study, 'PUT', { outline })
  expect(first.blocks).toEqual([])
  expect(second.citation?.page_text).toBe(body)
  const start = (text: string) => Array.from(body.slice(0, body.indexOf(text))).length
  expect(second.blocks).toEqual([
    { kind: 'excerpt', start: start(sentence), text: sentence },
    { kind: 'formula', start: start(formula), text: formula },
    { kind: 'widget', start: start(widget), text: widget },
  ])
  const quote = { document_id: doc.id, unit_index: 2, fingerprint: second.fingerprint, quote: sentence }
  const lines = await run<import('../src/podcast').Line[]>(study + '/podcast', 'POST', { language: 'en-US', quotes: [quote] })
  expect(lines[1]).toMatchObject({ text: sentence, start: start(sentence), citation: { passage: sentence } })
  const { draft } = await run<Workbench>(root, 'PATCH', { generate_quiz: { ...request, count: 2 } })
  const grade = await run<BatchResult>(root + '/submissions', 'POST', { ...draft, sheet: '√,√', confirm_submission: true })
  expect(grade.feedback.map(f => f?.citation.passage)).toEqual([sentence.slice(0, -1), formula.slice(0, -1)])
})

test('source practice leaves diagram-only pages readable and asks for a complete phrase from prose', async ({ page }) => {
  await page.goto('/')
  await openPane(page, '资料与目录')
  const materials = page.getByRole('region', { name: '学习资料' })
  const text = '# Diagram\n\n```verafolio-html\n<label>Size<input type="range"></label><button type="reset">Reset</button>\n```' +
    '\n\n# Backups\n\nRecord the last backup date.'
  await materials.locator('input[data-import]').setInputFiles({
    name: 'Recovery.md', mimeType: 'text/markdown', buffer: Buffer.from(text),
  })
  await materials.getByRole('button', { name: /Recovery.md/ }).click()
  const start = materials.getByRole('button', { name: '直接测验', exact: true })
  await start.click()
  const article = page.getByRole('article', { name: '学习区' })
  await expect(article).toContainText('本页没有可用于练习的正文。')
  await expect(article.getByLabel('补全原文')).toHaveCount(0)
  await expect(article.getByRole('heading', { name: /Diagram/ })).toBeVisible()
  await expect(article.locator('iframe[title="Interactive HTML"]')).toBeVisible()
  await article.getByRole('button', { name: '返回本章' }).click()
  await openPane(page, '资料与目录')
  await materials.getByLabel('阅读起点').selectOption('2')
  await start.click()
  await expect(article).toContainText('Record the last ____')
  await expect(article).not.toContainText('backup date')
  await article.getByLabel('补全原文').fill('backup date')
  await article.getByRole('button', { name: '核对答案' }).click()
  await expect(article).toContainText('与原文一致。')
  await expect(article).toContainText('Record the last backup date.')
})

test('a repeated or single word stays readable without manufacturing a counting question', async ({ page }) => {
  await page.goto('/')
  const { reading_only, cards } = await page.evaluate(async () => {
    const path = '/src/localVault.ts'
    const { localRequest } = await import(path) as typeof import('../src/localVault')
    const { id } = await localRequest<Space>('', 'POST', { subject: 'Sound', chapter: 'Notes' })
    const root = '/' + id
    await localRequest(root + '/documents', 'POST', { name: 'Speech', text: 'Echo.\n\n!!!，……\n\ngo go go.\n\n死死死死' })
    return localRequest<Workbench>(root, 'GET')
  })
  expect(cards).toHaveLength(4)
  expect(reading_only).toBe(true)
})
