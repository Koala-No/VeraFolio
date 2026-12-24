import { test, expect, type Page } from '@playwright/test'
import { openStudyActions, openPane, openSync, openDataManagement } from './nav'

test.use({storageState:{cookies:[], origins:[]}})

async function sync(page: Page) {
  const drawer = await openSync(page, '同步中心')
  await drawer.getByLabel('同步中心地址').fill(new URL(page.url()).origin, {timeout:3000})
  expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await Promise.all([
    page.waitForEvent('load', {timeout:8000}),
    drawer.getByRole('button',{name:'同步全部空间'}).click(),
  ])
  await expect(page.getByRole('banner')).toBeVisible()
}

async function add(page:Page, name:string) {
  await openPane(page,'资料与目录')
  await page.locator('input[data-import]').setInputFiles({
    name, mimeType:'text/markdown', buffer:Buffer.from('地球绕太阳公转。'),
  })
  await expect(page.locator('[data-document]').filter({hasText:name})).toBeVisible()
}

test('two standalone devices exchange deltas through the real hub, deduplicate files and honor deletion', async ({page,browser}) => {
  test.setTimeout(60000)
  const peer = await browser.newPage({viewport:page.viewportSize()!})
  await page.goto('/')
  await peer.goto(page.url())
  const transfers:string[] = []
  const events:string[] = []
  for (const tab of [page,peer]) tab.on('request', r => {
    if (r.url().includes('/api/sync/blobs/')) transfers.push(r.method())
    if (r.url().endsWith('/api/sync/push')) {
      for (const e of r.postDataJSON().events) events.push(e.entity_kind)
    }
  })
  await openStudyActions(page)
  await page.getByRole('button',{name:'新建空间'}).click()
  await page.getByLabel('学科名称').fill('天文')
  await page.getByLabel('当前章节').fill('公转')
  await page.getByRole('button',{name:'创建并进入'}).click()
  await expect(page.getByRole('heading',{name:'公转'})).toBeVisible()
  await add(page,'Orbit.md')
  await sync(page)
  await sync(peer)
  await peer.getByLabel('切换学习空间').selectOption({label:'天文 · 公转'})
  await expect(peer.getByRole('heading',{name:/Orbit.md/})).toBeVisible()
  await page.context().setOffline(true)
  await peer.context().setOffline(true)
  await add(page,'Motion.md')
  await add(peer,'Period.md')
  await page.context().setOffline(false)
  await peer.context().setOffline(false)
  await sync(peer)
  await sync(page)
  await sync(peer)
  for (const tab of [page,peer]) {
    await openPane(tab,'资料与目录')
    await expect(tab.locator('[data-document]')).toHaveCount(3)
  }
  expect(events.filter(k => k==='documents')).toHaveLength(3)
  expect(transfers).toEqual(['PUT','GET'])
  events.length=0
  await sync(page)
  expect(events).toEqual([])
  expect(transfers).toEqual(['PUT','GET'])
  await openDataManagement(page)
  await page.getByRole('button',{name:'删除当前空间',exact:true}).click()
  await page.getByRole('button',{name:'永久删除空间'}).click()
  await page.getByRole('button',{name:'立即执行'}).click()
  await expect(page.getByRole('banner')).toContainText('408')
  await sync(page)
  await sync(peer)
  await expect(peer.getByRole('option',{name:/天文/})).toHaveCount(0)
  await expect(peer.getByRole('banner')).toContainText('408')
  await peer.close()
})
