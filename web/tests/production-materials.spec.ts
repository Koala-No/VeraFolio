import { expect, test } from '@playwright/test'
import { pick, openPane } from './nav'

test.use({ hasTouch: true, reducedMotion: 'reduce' })

for (const en of [false, true]) test('import and inspect a public chapter ' + (en ? 'en' : 'zh'), async ({ page }, info) => {
  test.slow()
  const t = (zh: string, english: string) => en ? english : zh
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  async function capture(view: string) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      await page.evaluate(() => document.fonts.ready)
      const clipped = await page.locator('aside:visible, article:visible, dialog:visible, form:visible').evaluateAll(nodes =>
        nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.getAttribute('aria-label') || node.tagName))
      expect.soft(clipped, view).toEqual([])
      const tooSmall = await page.locator('.materials :is(button,summary,select,textarea,input:not([type=checkbox], [aria-hidden=true])):visible').evaluateAll(nodes =>
        nodes.filter(node => {
          const { width, height } = node.getBoundingClientRect()
          return width < 44 || height < 44
        }).map(node => node.getAttribute('aria-label') || node.textContent))
      expect.soft(tooSmall, view).toEqual([])
      await page.screenshot({ path: info.outputPath(view + '-' + colorScheme + '.png'), animations: 'disabled' })
    }
  }

  await page.goto('/')
  await button('模型设置').tap()
  await button('外观').tap()
  await button('跟随系统').tap()
  if (en) {
    await button('通用').tap()
    await pick(page.getByLabel('界面语言'), 'en-US')
  }
  await button(t('关闭设置', 'Close settings')).tap()
  await button(t('新建空间', 'New space')).tap()
  await page.getByLabel(t('学科名称', 'Subject'), { exact: true }).fill('数学')
  await page.getByLabel(t('当前章节', 'Current chapter')).fill('函数与图形')
  await button(t('创建并进入', 'Create and open')).tap()
  await expect(page.getByRole('heading', { name: '函数与图形' })).toBeVisible()
  await openPane(page, en ? 'Sources' : '资料与目录')
  await capture('empty')
  await button(t('导入资料', 'Import materials')).tap()
  await capture('import')
  const paste = button(t('粘贴文字', 'Paste text'))
  await paste.tap()
  const draft = page.getByRole('textbox', { name: t('资料正文', 'Source text'), exact: true })
  await draft.fill('正方形的面积等于边长的平方。')
  await paste.tap()
  await expect(draft).toBeHidden()
  await paste.tap()
  await expect(draft).toHaveValue('正方形的面积等于边长的平方。')
  await capture('paste')
  await paste.tap()
  const picker = page.waitForEvent('filechooser')
  await button(t('选择文件', 'Choose files')).tap()
  await (await picker).setFiles('../docs/interactive-widgets.md')
  await expect(page.locator('[data-stage=ready]')).toBeAttached()
  await openPane(page, en ? 'Sources' : '资料与目录')
  const source = page.getByRole('region', { name: t('学习资料', 'Study materials') })
    .getByRole('button', { name: /interactive-widgets\.md/ })
  await expect(source).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('navigation', { name: t('本章目录', 'Chapter outline') })
    .getByRole('button').nth(2)).toBeInViewport({ ratio: 1 })
  const filename = source.getByText('interactive-widgets.md', { exact: true })
  expect(await filename.evaluate(node => node.scrollWidth <= node.clientWidth + 1 &&
    node.scrollHeight <= node.clientHeight + 1)).toBe(true)
  await expect(button(t('进入精读', 'Read'))).toHaveAccessibleDescription('interactive-widgets.md')
  await capture('materials')
  await source.tap()
  await expect(page.getByText(t('全部已解析', 'Fully parsed'))).toBeVisible()
  await capture('details')
  await source.tap()
  await button(t('搜索资料', 'Search materials')).tap()
  const query = page.getByRole('textbox', { name: t('追问资料', 'Search sources') })
  await expect(query).toBeFocused()
  await query.fill('代码块')
  await query.press('Enter')
  await expect(page.getByRole('region', { name: t('资料原文出处', 'Source citation') }).first()).toContainText('代码块')
  await capture('search')
  await query.press('Escape')
  await button(t('进入精读', 'Read')).tap()
  await expect(page.getByRole('heading', { name: '交互图示' })).toBeVisible()
  await capture('reading')
  await page.getByText(t('从本页录入试题', 'Add a question from this page')).tap()
  await page.getByRole('form', { name: t('录入试题', 'Add a question') }).scrollIntoViewIfNeeded()
  await capture('question')
})
