import { expect, test, type Page } from '@playwright/test'
import { chooseStudyMode, openDataManagement, openPane, openRightTab, openSync } from './nav'

async function openOfflineApp(page: Page) {
  await page.goto('/')
  await expect(page.getByLabel('输入问题')).toBeVisible()
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
}

test('a saved draft survives closing, reopening a space and reloading without a network', async ({ page, context, baseURL }, info) => {
  test.slow()
  const origins = new Set<string>()
  const updates = 'https://api.github.com/repos/Koala-No/VeraFolio/releases?per_page=30'
  const checks: string[] = []
  await context.route(updates, route => {
    const request = route.request()
    checks.push(request.method())
    expect(request.headers()).not.toHaveProperty('referer')
    expect(request.postData()).toBeNull()
    return route.fulfill({json:[]})
  })
  context.on('request', request => {
    if (request.url() === updates) return
    const url = new URL(request.url())
    if (url.protocol.startsWith('http')) origins.add(url.origin)
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await openOfflineApp(page)
  expect(checks).toEqual(['GET'])
  await context.setOffline(true)
  await page.reload()
  await button('新建空间').click()
  await page.getByLabel('学科名称').fill('地理')
  await page.getByLabel('当前章节').fill('潮汐')
  await button('创建并进入').click()
  await expect(page.getByRole('heading', { name: '潮汐' })).toBeVisible()
  await openPane(page, '资料与目录')
  await button('导入资料').click()
  await page.locator('input[data-import]').setInputFiles({
    name: 'Tides.md', mimeType: 'text/markdown',
    buffer: Buffer.from('海洋潮汐是海水发生周期性涨落的现象。\n\n月球引力会影响海洋潮汐。'),
  })
  await expect(page.locator('[data-stage=ready]').first()).toBeVisible()
  await chooseStudyMode(page, '直接测')
  await page.getByLabel('批量作答').fill('?,?')
  await expect(page.getByRole('navigation', { name: '测验题号' })).toContainText('已保存')
  const link = page.url()
  expect(new URL(link).searchParams.get('space')).toBeTruthy()
  await page.close()
  page = await context.newPage()
  await page.goto(link)
  const sheet = page.getByLabel('批量作答')
  await expect(sheet).toHaveValue('?,?')
  await page.reload()
  await expect(sheet).toHaveValue('?,?')
  await page.screenshot({ path: info.outputPath('restored.png') })
  await button('确认交卷').click()
  await expect(page.getByRole('region', { name: '交卷摘要' })).toContainText('仅供练习 2')
  await openSync(page, '离线归档')
  await page.getByLabel('地理 · 潮汐').check()
  const archive = page.waitForEvent('download')
  await button('导出所选空间').click()
  const download = await archive
  await page.getByLabel('导入归档').setInputFiles(await download.path())
  await Promise.all([page.waitForEvent('load'), button('确认合并').click()])
  await expect(page.getByRole('combobox', { name: '切换学习空间' })).toContainText('地理 · 潮汐')
  await openRightTab(page, '掌握进度')
  await expect(page.getByRole('region', { name: '交卷摘要' })).toContainText('仅供练习 2')
  await openPane(page, '资料与目录')
  await expect(button('Tides.md 共 2 页')).toBeVisible()
  await openDataManagement(page)
  await button('删除当前空间').click()
  await button('永久删除空间').click()
  await button('立即执行').click()
  await expect(page.getByLabel('输入问题')).toBeVisible()
  await expect(page).toHaveURL('/')
  await page.reload()
  await expect(page.getByLabel('输入问题')).toBeVisible()
  await page.screenshot({ path: info.outputPath('home.png') })
  expect([...origins]).toEqual([baseURL])
  expect(checks).toEqual(['GET'])
})

test('private requests and other pages bypass the offline app', async ({ page, context }) => {
  await openOfflineApp(page)
  const requests = async () => page.evaluate(async () => {
    const results = await Promise.allSettled([
      fetch('/api/spaces'), fetch('/appearance.js?token=private'),
      fetch('/pdfjs/wasm/qcms_bg.wasm', { headers: { Authorization: 'Bearer private' } }),
      fetch('/pdfjs/wasm/qcms_bg.wasm', { headers: { Range: 'bytes=0-9' } }),
      fetch('/appearance.js', { cache: 'no-store' }),
      fetch('/appearance.js', { method: 'POST', body: 'private' }),
    ].map(async response => (await response).text()))
    return results.map(result => result.status === 'fulfilled' ? result.value.slice(0, 20) : 'offline')
  })
  await page.route(/\/(api\/spaces|appearance\.js.*|qcms_bg\.wasm|other\.html|\?token=private)$/, route =>
    route.fulfill({ contentType: 'text/html', body: 'private', headers: { 'Cache-Control': 'no-store' } }))
  expect(await requests()).toEqual(Array(6).fill('private'))
  for (const path of ['/other.html', '/?token=private']) {
    await page.goto(path)
    await expect(page.locator('body')).toHaveText('private')
  }
  await page.unrouteAll()
  await context.setOffline(true)
  await page.goto('/')
  await expect(page.getByLabel('输入问题')).toBeVisible()
  expect(await requests()).toEqual(Array(6).fill('offline'))
  const leaks = await page.evaluate(async () => {
    const result = []
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) {
        const url = new URL(request.url)
        if (url.origin !== location.origin || url.search || request.headers.has('Authorization')
          || !/^\/(?:index\.html$|appearance\.js$|(?:assets|pdfjs|brand|fonts)\/)/.test(url.pathname)) result.push(request.url)
      }
    }
    return result
  })
  expect(leaks).toEqual([])
})

test('a missing OCR file cannot install a partial release and reconnecting repairs offline startup', async ({ page, context }) => {
  const model = '**/assets/eng.traineddata-*.gz'
  let replaced = false
  await context.route(model, route => {
    replaced = true
    return route.fulfill({ contentType: 'text/html', body: '<title>Fallback</title>' })
  })
  await page.goto('/')
  await expect(page.getByLabel('输入问题')).toBeVisible()
  await expect.poll(() => replaced).toBe(true)
  await expect.poll(() => page.evaluate(async () => !!await navigator.serviceWorker.getRegistration())).toBe(false)
  await context.unroute(model)
  await context.setOffline(true)
  await context.setOffline(false)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await (await caches.open(name)).delete('/index.html')
  })
  await page.reload()
  await expect(page.getByLabel('输入问题')).toBeVisible()
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByLabel('输入问题')).toBeVisible()
})
