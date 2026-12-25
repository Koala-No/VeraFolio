import { pick } from './nav'
import { expect, test, type Page } from '@playwright/test'

// Blink's pointer flags are 2 for touch and 4 for a mouse. Touch emulation overrides these flags.
test.use({ hasTouch: true, launchOptions: { args: ['--blink-settings=availablePointerTypes=6,primaryPointerType=4'] } })

async function checkTargets(page: Page) {
  const failures = await page.locator(':is(button, select, input, textarea):visible').evaluateAll(controls =>
    controls.flatMap(control => {
      const { left, right, width, height } = control.getBoundingClientRect()
      if (width >= 44 && height >= 44 && left >= 0 && right <= innerWidth) return []
      return [{ label: control.getAttribute('aria-label') ?? control.textContent, left, width, height }]
    }))
  const overflow = await page.locator('body, aside:visible, main:visible').evaluateAll(panes =>
    panes.filter(pane => pane.scrollWidth > pane.clientWidth).map(pane => pane.tagName))
  expect.soft({ failures, overflow }, JSON.stringify(page.viewportSize())).toEqual({ failures: [], overflow: [] })
}

test('Home, navigation and learning keep 44px touch targets in both orientations', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile'
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  for (const [width, height] of mobile ? [[360, 800], [800, 360]] : [[1440, 900], [1180, 820]]) {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    await expect(page.getByRole('textbox', { name: '输入问题' })).toBeVisible()
    await checkTargets(page)
    if (mobile) {
      await button('展开侧栏').tap()
      await checkTargets(page)
    }
    await button('学习').tap()
    await expect(page.getByLabel('搜索学习记录')).toBeVisible()
    await checkTargets(page)
  }
})

test.describe('Mouse and touchscreen', () => {
  test.use({ hasTouch: false })

  test('English chat choices fit and stay touchable with a mouse attached', async ({ page }) => {
    await page.goto('/')
    expect(await page.evaluate(() => matchMedia('(pointer: fine) and (any-pointer: coarse)').matches)).toBe(true)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('模型设置').click()
    await button('通用').click()
    await pick(page.getByLabel('界面语言'), 'en-US')
    await button('Close settings').click()
    await button('Research').click()
    await pick(page.getByLabel('Response preference'), 'detail')
    await checkTargets(page)
  })
})
