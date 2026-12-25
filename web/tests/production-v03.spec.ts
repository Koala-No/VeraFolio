import { expect, test } from '@playwright/test'
import { pick, openPane, openSettings } from './nav'

test.use({ hasTouch: true, timezoneId: 'Asia/Shanghai' })

for (const en of [false, true]) test('public document to offline review and planning ' + (en ? 'en' : 'zh'), async ({ page }, info) => {
  test.slow()
  const mobile = info.project.name === 'mobile'
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const sources = () => openPane(page, en ? 'Sources' : '资料与目录')
  async function capture(view: string) {
    await page.evaluate(() => document.fonts.ready)
    const overflow = await page.locator('html, body, aside:visible, main:visible, article:visible, section:visible').evaluateAll(nodes =>
      nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.getAttribute('aria-label') || el.className || el.tagName))
    expect.soft(overflow, view).toEqual([])
    const small = await page.locator('section[aria-label]:visible :is(button, summary, select, input:not([type="checkbox"])):visible').evaluateAll(controls =>
      controls.filter(el => {
        const { width, height } = el.getBoundingClientRect()
        return width < 44 || height < 44
      }).map(el => [el.getAttribute('aria-label') || el.textContent, el.clientWidth, el.clientHeight]))
    expect.soft(small, view).toEqual([])
    await page.screenshot({ path: info.outputPath(view + '.png'), animations: 'disabled' })
  }

  await page.clock.setFixedTime(new Date('2026-12-24T09:30:00+08:00'))
  await page.goto('/')
  if (en) {
    await button('模型设置').tap()
    await button('外观').tap()
    await button('深色').tap()
    await button('通用').tap()
    await pick(page.getByLabel('界面语言'), 'en-US')
    await button('Close settings').tap()
  }
  const create = button(en ? 'New space' : '新建空间')
  await expect(create).toBeInViewport()
  await capture('home')
  await create.tap()
  const subject = page.getByLabel(en ? 'Subject' : '学科名称', { exact: true })
  await expect(subject).toHaveValue('')
  await subject.fill(en ? 'Software design' : '数学可视化')
  const chapter = en ? 'Cross-platform clients' : '交互图示与几何'
  await page.getByLabel(en ? 'Current chapter' : '当前章节').fill(chapter)
  await button(en ? 'Create and open' : '创建并进入').tap()
  await expect(page.getByRole('heading', { name: chapter })).toBeVisible()
  await sources()
  await button(en ? 'Import materials' : '导入资料').tap()
  const picker = page.waitForEvent('filechooser')
  await button(en ? 'Choose files' : '选择文件').tap()
  await (await picker).setFiles(en ? '../docs/adr/0001-vite-spa-and-tauri-over-nextjs-ssr.md' : '../docs/interactive-widgets.md')
  const file = page.getByRole('region', { name: en ? 'Study materials' : '学习资料' })
    .getByRole('button', { name: en ? /0001-vite-spa/ : /interactive-widgets/ })
  await file.tap()
  await expect(page.getByText(en ? 'Fully parsed' : '全部已解析')).toBeVisible()
  await file.tap()
  await button(en ? 'Read' : '进入精读').tap()
  const article = page.getByRole('article', { name: en ? 'Study area' : '学习区' })
  await expect(article).toContainText(en ? 'Tauri v2' : '每段最多显示 8 个图示')
  await expect(button(en ? 'Next' : '下一张')).toBeEnabled()
  await capture('reading')
  if (en) {
    const lines = await article.getByRole('heading', { level: 1 }).evaluate(title => {
      const tail = document.createRange()
      tail.selectNodeContents(title)
      tail.setStart(title.firstChild!, title.textContent!.lastIndexOf('Next.js SSR'))
      return tail.getClientRects().length
    })
    expect.soft(lines, 'Keep the final phrase of the public chapter title on one line').toBe(1)
  }
  for (const [theme,zh,label] of [
    ['cream','奶油','Cream'], ['glass','玻璃','Glass'], ['snow','雪白','Snow'],
    ['dark','深色','Dark'], ['light','浅色','Light'],
  ]) {
    if (en && theme === 'light') break
    await openSettings(page)
    await button(en ? 'Appearance' : '外观').tap()
    await button(en ? label : zh).tap()
    await button(en ? 'Close settings' : '关闭设置').tap()
    await openPane(page,en ? 'Study' : '学习主区')
    await expect(page.locator('html')).toHaveAttribute('data-theme',theme)
    await expect(article).toContainText(en ? 'Tauri v2' : '每段最多显示 8 个图示')
    await expect(article.locator('.ink-page')).toHaveCSS('background-color', /^rgb\(/)
    await expect(article.locator('.reader-prose')).toHaveCSS('background-color', /^rgb\(/)
    await capture('reading-'+theme)
  }
  if (!mobile) {
    const toggle = button(en ? 'Search materials' : '搜索资料')
    await toggle.tap()
    const search = page.getByRole('textbox', { name: en ? 'Search sources' : '追问资料' })
    await expect(search).toBeFocused()
    const space = await search.evaluate((input: HTMLInputElement) => {
      const context = document.createElement('canvas').getContext('2d')!
      const style = getComputedStyle(input)
      context.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ')
      return input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        - context.measureText(input.placeholder).width
    })
    expect(space, 'The full search hint should fit in the sources pane').toBeGreaterThanOrEqual(0)
    await capture('search')
    await toggle.tap()
  }
  if (!en) {
    await button('下一张').tap()
    const widget = article.frameLocator('iframe[title="Interactive HTML"]')
    await widget.getByLabel('边长').press('ArrowRight')
    await widget.getByLabel('两个正方形').check()
    await expect(widget.locator('output')).toHaveText('32')
    await capture('widget')
    await button('上一张').tap()
    await expect(article).toContainText('每段最多显示 8 个图示')
  }

  await article.getByText(en ? 'Add a question from this page' : '从本页录入试题').tap()
  const form = article.getByRole('form', { name: en ? 'Add a question' : '录入试题' })
  await pick(form.getByLabel(en ? 'Question type' : '题型'), 'judge')
  const prompt = en ? 'The desktop and Android apps use Tauri v2.' : '每段最多可以显示 8 个图示。'
  const question = form.getByLabel(en ? 'Question' : '题干', { exact: true })
  await question.fill(prompt)
  await pick(form.getByLabel(en ? 'Answer key' : '标准答案'), '√')
  await form.getByRole('checkbox').check()
  await button(en ? 'Save question' : '确认录入').tap()
  await expect(question).toHaveValue('')
  await sources()
  await button(en ? 'Study tools' : '学习工具').tap()
  await button(en ? 'Custom quiz' : '按需组卷').tap()
  await button(en ? 'Generate quiz' : '生成测验').tap()
  await expect(page.getByText(prompt)).toBeVisible()
  await page.getByLabel(en ? 'Batch answers' : '批量作答').fill('×')
  await button(en ? 'Submit quiz' : '确认交卷').tap()
  await expect(page.getByRole('region', { name: en ? 'Submission summary' : '交卷摘要' })).toBeVisible()

  await page.clock.setFixedTime(new Date('2026-12-25T09:30:00+08:00'))
  await page.reload()
  await expect(button(en ? 'Start review' : '开始复习')).toBeVisible()
  await sources()
  await button(en ? 'Study tools' : '学习工具').tap()
  await button(en ? 'Mistakes and plan' : '错题本与计划').tap()
  const plan = page.getByRole('region', { name: en ? 'Review and planning' : '复习与计划' })
  await expect(plan).toContainText(prompt)
  await capture('review')
  await button(en ? 'Board' : '看板').tap()
  await page.context().setOffline(true)
  async function add(title: string) {
    await plan.getByLabel(en ? 'Task title' : '任务名称').fill(title)
    await button(en ? 'Add task' : '添加任务').tap()
    const card = plan.getByRole('group', { name: title })
    await expect(card).toBeVisible()
    return card
  }
  const archived = await add(en ? 'Read the design decision' : '读完图示说明')
  await archived.getByRole('button', { name: en ? 'Archive' : '归档' }).tap()
  await expect(plan.getByText(en ? 'Archived tasks (1)' : '已归档任务 (1)')).toBeVisible()
  const task = en ? 'Trace a client request' : '画出正方形的面积变化'
  const card = await add(task)
  if (mobile) await card.getByRole('button', { name: en ? 'In progress' : '进行中' }).tap()
  else await card.press('ArrowRight')
  await expect(plan.getByRole('region', { name: en ? 'In progress' : '进行中' })).toContainText(task)
  await plan.getByText(en ? 'Archived tasks (1)' : '已归档任务 (1)').tap()
  await button(en ? 'Restore' : '恢复').scrollIntoViewIfNeeded()
  await capture('board')
  await button(en ? 'Calendar' : '日历').tap()
  await expect(plan).toContainText(task)
  await expect(button(en ? 'Retry' : '重做')).toBeVisible()
  await capture('calendar')
})
