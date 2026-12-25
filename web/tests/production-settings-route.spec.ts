import { expect, test } from '@playwright/test'
import { openSettings } from './nav'

test('Settings uses one history entry and keeps the home draft and its focus', async ({ page }) => {
  await page.goto('/')
  const prompt = page.getByRole('textbox', { name: '输入问题' })
  const draft = '讲解循环队列的入队和出队。\n'.repeat(25)
  await prompt.fill(draft)
  const offset = await prompt.evaluate(el => {
    el.scrollTop = el.scrollHeight
    return el.scrollTop
  })
  await prompt.press('Control+,')
  const panel = page.getByRole('dialog', { name: '个人设置' })
  await expect(panel).toBeVisible()
  await expect(page).toHaveURL('/?settings=general')
  await panel.getByRole('button', { name: '就绪度' }).click()
  await expect(page).toHaveURL('/?settings=readiness')
  await expect(panel.getByRole('heading', { name: '服务状态' })).toBeInViewport()
  await page.goBack()
  await expect(page).toHaveURL('/')
  await expect(prompt).toBeFocused()
  await expect(prompt).toHaveValue(draft)
  expect(await prompt.evaluate(el => el.scrollTop)).toBe(offset)
})

test('Settings covers the whole study toolbar and closes to the same space', async ({ page }, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await button('新建空间').click()
  await page.getByLabel('学科名称').fill('数据结构')
  await page.getByLabel('当前章节').fill('队列')
  await button('创建并进入').click()
  await expect(page).toHaveURL(/\/space\/[^/?]+$/)
  const space = page.url()
  const panel = page.getByRole('dialog', { name: '个人设置' })
  await openSettings(page)
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('heading', { level: 1 })).toBeFocused()
  await expect(button('关闭设置')).toHaveCSS('outline-style', 'none')
  await expect(panel.getByRole('link').first()).toHaveAttribute('href', '/')
  expect(await panel.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() })
  expect(await panel.evaluate(el => el.matches(':modal') && el.contains(document.elementFromPoint(innerWidth / 2, 20)))).toBe(true)
  await page.screenshot({ path: info.outputPath('settings-cover.png') })
  await panel.getByRole('link').first().press('Tab')
  await expect(button('关闭设置')).toBeFocused()
  await expect(button('关闭设置')).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(space)
  await expect(button('设置')).toBeFocused()

  await openSettings(page)
  await button('关闭设置').click()
  await expect(page).toHaveURL(space)
  await expect(button('设置')).toBeFocused()

  await openSettings(page)
  await panel.getByRole('link').first().click()
  await expect(page).toHaveURL('/')
  await expect(panel).toHaveCount(0)
})

test('Closing a settings deep link stays on the source catalog', async ({ page }) => {
  await page.goto('/sources?settings=appearance')
  await expect(page.getByRole('heading', { name: '外观' })).toBeVisible()
  await page.getByRole('button', { name: '返回', exact: true }).click()
  await expect(page).toHaveURL('/sources')
  await expect(page.getByRole('button', { name: '添加资料', exact: true }).first()).toBeVisible()
})
