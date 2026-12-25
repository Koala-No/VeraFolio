import { expect, test } from '@playwright/test'
import { openPane } from './nav'

const base = process.env.VERAFOLIO_BASE ?? '/'

test('LocalVault restores the sample and library offline under the deployment path', async ({ page, context, baseURL }, info) => {
  test.slow()
  const failures: string[] = []
  context.on('response', response => {
    if (response.url().startsWith(baseURL!) && response.status() >= 400) failures.push(response.url())
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const capture = async (name: string) => {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  }
  await page.addInitScript(() => localStorage.setItem('verafolio.theme', 'glass'))
  await page.goto(base)
  await expect(button('体验 408 样章')).toBeVisible()
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const cached = await page.evaluate(async () => {
    const [name] = await caches.keys()
    return (await (await caches.open(name)).keys()).map(entry => new URL(entry.url).pathname)
  })
  expect(cached.every(path => path.startsWith(base))).toBe(true)
  expect(cached).toEqual(expect.arrayContaining([
    base + 'brand/favicon.svg', base + 'fonts/NotoSansSC-UI.woff2',
    expect.stringMatching(/wa-sqlite-async-.*\.wasm$/),
  ]))
  await capture('home')
  await button('模型设置').click()
  await expect(button('自定义')).toBeVisible()
  await capture('models')
  await page.keyboard.press('Escape')
  await context.setOffline(true)
  await button('体验 408 样章').click()
  await expect(page.getByRole('article')).toContainText('front 为 6')
  expect(new URL(page.url()).pathname.startsWith(base + 'space/')).toBe(true)
  await page.getByRole('radio').nth(1).check()
  await button('不确定').click()
  await expect(page.getByLabel('批量作答')).toHaveValue('B?')
  await capture('quiz')
  await page.reload()
  await expect(page.getByLabel('批量作答')).toHaveValue('B?')
  await button('确认交卷').click()
  await expect(page.getByRole('region', { name: '交卷摘要' })).toBeVisible()
  await openPane(page, '学习主区')
  const review = page.getByRole('region', { name: /第 1 题.*循环队列/ })
  await expect(review).toContainText('6、7、0')
  await expect(review.frameLocator('iframe[title=SVG]').locator('svg')).toBeVisible()
  await capture('wrap')
  await page.getByRole('combobox', { name: '切换学习空间' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await capture('spaces')
  await page.goto(base + 'sources')
  await page.reload()
  await expect(button('添加资料').first()).toBeVisible()
  expect(failures).toEqual([])
})
