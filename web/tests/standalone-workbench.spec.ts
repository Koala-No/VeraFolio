import { expect, test } from '@playwright/test'
import { programs } from './tracePrograms'
import { pick, chooseStudyMode, openStudyActions, openRightTab, openSettings, openPane } from './nav'

test('dark mode keeps the trace and private notes readable', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('verafolio.theme', 'system'))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  await openRightTab(page, 'AI 解析与图解')
  await page.getByText('代码执行轨迹图', { exact: true }).click()
  await page.getByLabel('源代码', { exact: true }).fill(programs.list)
  await page.getByLabel('整数输入').fill('3 5 8')
  await page.getByRole('button', { name: '运行代码' }).click()
  const trace = page.getByRole('region', { name: '执行快照' })
  await expect(trace.getByRole('button', { name: '下一步' })).toHaveCSS('min-height', '44px')
  await expect(trace.getByRole('img', { name: '堆节点与指针' }).locator('rect').first()).toHaveCSS('fill', 'rgb(45, 45, 42)')
  await trace.screenshot({ path: info.outputPath('dark-trace.png') })
  await chooseStudyMode(page, '直接测')
  await page.getByRole('button', { name: '标记疑问' }).first().click()
  const note = page.getByRole('textbox', { name: '本题疑问' })
  await expect(note).toBeFocused()
  await expect(note).toHaveCSS('background-color', 'rgb(45, 45, 42)')
  await expect(note).toHaveCSS('color', 'rgb(250, 249, 245)')
})

for (const english of [false, true]) {
  test(`the reading workspace stays legible in light and dark (${english ? 'en' : 'zh'})`, async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem('verafolio.theme', 'system'))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/')
    if (english) {
      await openSettings(page)
      await pick(page.getByLabel('界面语言'), 'en-US')
      await page.keyboard.press('Escape')
      await openPane(page, 'Study')
    }
    const space = page.getByRole('combobox', { name: english ? 'Switch space' : '切换学习空间' })
    const next = page.getByRole('article').getByRole('button', { name: english ? 'Next' : '下一张', exact: true })
    const passage = page.getByRole('group', { name: english ? 'Passage ink' : '手写批注' }).getByRole('paragraph').first()
    await expect(passage).toHaveCSS('font-family', /Anthropic Serif Web Text/)
    const size = info.project.name === 'desktop' ? 17 : 16
    await expect(passage).toHaveCSS('font-size', size + 'px')
    await expect(passage).toHaveCSS('line-height', (size * 1.75) + 'px')
    expect((await passage.boundingBox())!.width).toBeLessThanOrEqual(752)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(next).toHaveCSS('background-color', colorScheme === 'dark' ? 'rgb(145, 180, 255)' : 'rgb(37, 99, 235)')
      const logo = page.getByRole('link', { name: english ? 'Back to home' : '返回首页' })
      const brand = logo.getByRole('img', { name: 'VeraFolio' })
      await expect(brand).toHaveAttribute('src', colorScheme === 'dark' ? '/brand/dark-word.svg' : '/brand/topbar-word.svg')
      const mobile = info.project.name === 'mobile'
      await page.screenshot({ path: info.outputPath(`reader-${colorScheme}.png`) })
      expect(await next.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThan(0.001)
      const spare = await space.evaluate((select: HTMLSelectElement) => {
        const context = document.createElement('canvas').getContext('2d')!
        const style = getComputedStyle(select)
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        const text = context.measureText(select.selectedOptions[0].text).width
        return select.clientWidth - text - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      })
      expect(spare, 'leave room for the native menu arrow').toBeGreaterThanOrEqual(18)
      if (mobile) await page.getByRole('button', { name: english ? 'Sources' : '资料与目录', exact: true }).click()
      const outline = page.getByRole('heading', { name: english ? 'Chapter outline' : '本章目录' })
      await expect(outline).toHaveCSS('font-size', '14px')
      if (mobile) await page.getByRole('button', { name: english ? 'Study' : '学习主区', exact: true }).click()
      await expect(next).toBeInViewport({ ratio: 1 })
    }
  })

  test(`VeraFolio keeps the active study controls in reach in ${english ? 'English' : 'Chinese'}`, async ({ page }, info) => {
    await page.goto('/')
    if (english) {
      await openSettings(page)
      await pick(page.getByLabel('界面语言'), 'en-US')
      await page.keyboard.press('Escape')
      await openPane(page, 'Study')
    }
    const header = page.getByRole('banner')
    await expect(header).toHaveCSS('height', '52px')
    await openStudyActions(page)
    const modes = header.getByRole('group', { name: english ? 'Study mode' : '学习模式' })
    await expect(modes.getByRole('button')).toHaveCount(3)
    const scope = header.getByRole('button', { name: english ? /Scope/ : /当前范围/ })
    await expect(scope).toHaveAccessibleName(english ? /408.*Stacks & Queues.*1\/4/ : /408.*栈与队列.*1\/4/)
    const mobile = info.project.name === 'mobile'
    await expect(page.locator('.om-topbar-left')).toHaveCSS('height', '52px')
    await expect(page.getByRole('img', { name: 'VeraFolio', exact: true })).toBeInViewport({ ratio: 1 })
    for (const button of await header.getByRole('button').all()) {
      await expect(button).toBeInViewport({ ratio: 1 })
      const box = (await button.boundingBox())!
      expect(Math.min(box.height, box.width)).toBeGreaterThanOrEqual(44)
    }
    await scope.press('Enter')
    await expect(header.getByRole('list')).toContainText(english ? 'Stacks & Queues' : '栈与队列')
    await scope.press('Enter')
    if (mobile) await page.keyboard.press('Escape')
    const next = page.getByRole('article').getByRole('button', { name: english ? 'Next' : '下一张', exact: true })
    await expect(next).toBeInViewport({ ratio: 1 })
    await expect(next).toHaveCSS('background-color', 'rgb(37, 99, 235)')
    const progress = page.getByRole('progressbar', { name: english ? 'Reading progress' : '阅读进度' })
    await expect(progress).toHaveAttribute('max', '4')
    await expect(progress).toHaveAttribute('value', '1')
    await next.click()
    await expect(progress).toHaveAttribute('value', '2')
    const source = page.getByRole('article').getByRole('button', { name: english ? 'View source' : '回到原文' })
    await source.scrollIntoViewIfNeeded()
    const before = (await source.boundingBox())!.y
    await source.press('Enter')
    await page.getByRole('button', { name: english ? 'Hide source' : '收起原文' }).click()
    await expect(source).toBeFocused()
    expect((await source.boundingBox())!.y).toBeCloseTo(before, 0)
    if (mobile) await page.setViewportSize({ width: 320, height: 800 })
    await openStudyActions(page)
    expect(await modes.evaluate(group => group.scrollWidth <= group.clientWidth)).toBe(true)
    for (const action of await header.getByRole('button').all()) {
      await expect(action).toBeInViewport({ ratio: 1 })
      expect(await action.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth >= 44)).toBe(true)
    }
  })
}
