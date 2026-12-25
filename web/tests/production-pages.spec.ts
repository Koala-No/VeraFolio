import { test, expect } from '@playwright/test'

test('project site serves standalone assets and offline navigation', async ({ page, context, baseURL }, info) => {
  const base = process.env.VERAFOLIO_BASE ?? '/'
  const missing: string[] = []
  context.on('response', response => {
    if (response.url().startsWith(baseURL + '/') && response.status() >= 400) missing.push(response.url())
  })
  const button = (name: string) => page.getByRole('button', {name, exact:true})
  const capture = async (name:string) => {
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({path:info.outputPath(name + '.png')})
  }
  if (base !== '/') {
    const entry = await page.request.get(base + 'index.html')
    const fallback = await page.request.get(base + '404.html')
    expect(fallback.ok()).toBeTruthy()
    expect(await fallback.text()).toBe(await entry.text())
  }
  await page.goto(base)
  await expect(button('体验 408 样章')).toBeVisible()
  await capture('light')
  await button('模型设置').click()
  await button('外观').click()
  await button('玻璃').click()
  await button('关闭设置').click()
  await capture('glass')
  await button('模型设置').click()
  await button('通用').click()
  await page.getByRole('combobox', { name: '模型输出语言' }).click()
  await expect(page.getByRole('searchbox', {name:'搜索选项'})).toBeVisible()
  await capture('picker')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const assets = await page.evaluate(async () => {
    const paths: string[] = []
    for (const key of await caches.keys()) {
      const cache = await caches.open(key)
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname)
    }
    return paths
  })
  expect(assets.every(path => path.startsWith(base))).toBe(true)
  for (const prefix of ['assets/wa-sqlite-', 'fonts/', 'brand/favicon.svg', 'pdfjs/wasm/']) {
    expect(assets.some(path => path.startsWith(base + prefix)), prefix).toBe(true)
  }
  await context.setOffline(true)
  await page.goto(base + 'sources')
  await expect(button('添加资料')).toBeVisible()
  await page.reload()
  await expect(button('添加资料')).toBeVisible()
  expect(missing).toEqual([])
})
