import { expect, test } from '@playwright/test'
import { closeSettings, openPane, openSettings } from './nav'

test('standalone controls, reading and code render with the bundled fonts', async ({ page, context, baseURL }, info) => {
  const fontOrigins = new Set<string>()
  page.on('request', request => {
    if (request.resourceType() === 'font') fontOrigins.add(new URL(request.url()).origin)
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  async function rendered(selector: string) {
    await page.evaluate(() => document.fonts.ready)
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    return fonts.filter(f => f.isCustomFont && f.glyphCount > 0).map(f => f.familyName).join(', ')
  }

  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(button('新建空间')).toBeVisible()
  const fontBytes = () => page.evaluate(async () => {
    await document.fonts.ready
    return performance.getEntriesByType('resource')
      .filter(entry => entry.name.endsWith('.woff2'))
      .reduce((bytes, entry) => bytes + (entry as PerformanceResourceTiming).encodedBodySize, 0)
  })
  expect(await fontBytes()).toBeLessThan(1024 * 1024)
  await button('新建空间').click()
  expect(await rendered('dialog[open] h2')).toContain('Noto Sans SC')
  await page.getByLabel('学科名称').fill('数学')
  await page.getByLabel('当前章节').fill('面积')
  await button('创建并进入').click()
  await openSettings(page)
  await button('外观').click()
  await expect(page.getByRole('group', { name: '主题' })).toBeVisible()
  expect(await fontBytes()).toBeLessThan(1024 * 1024)
  await closeSettings(page, 'Escape')
  await openPane(page, '资料与目录')
  await button('导入资料').click()
  await page.locator('input[data-import]').setInputFiles({
    name: 'Area.md', mimeType: 'text/markdown', buffer: Buffer.from('Area 是长和宽的**乘积** `a * b`。'),
  })
  await expect(page.locator('[data-stage=ready]')).toBeAttached()
  await openPane(page, '学习主区')
  await expect(page.getByRole('article').locator('code')).toHaveText('a * b')
  await page.evaluate(() => document.fonts.ready)
  await context.setOffline(true)
  expect(await rendered('article p:has(code)')).toContain('Anthropic Serif Web')
  expect(await rendered('article p strong')).toContain('Noto Serif SC')
  expect(await rendered('article code')).toContain('Anthropic Mono Web')
  expect([...fontOrigins]).toEqual([baseURL])
  await page.screenshot({ path: info.outputPath('fonts.png') })
})
