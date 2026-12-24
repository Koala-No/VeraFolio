import { expect, test, type Page } from '@playwright/test'
import { chooseStudyMode, openDataManagement, openPane, openRightTab, openSprint } from './nav'

const server = 'http://127.0.0.1:' + process.env.VERAFOLIO_AUTH_PORT

async function openConnection(page: Page) {
  const tablist = page.getByRole('tablist', { name: '右栏功能切换' })
  const mobileSwitcher = page.getByRole('group', { name: '工作区切换' })
  const summary = page.getByText('连接设置', { exact: true }).filter({ visible: true })
  const home = page.getByRole('button', { name: '新建空间', exact: true })
  await expect(tablist.or(mobileSwitcher).or(summary).or(home).first()).toBeVisible()
  if ((await tablist.count()) > 0 || (await mobileSwitcher.count()) > 0) {
    await openRightTab(page, '记忆与同步')
  } else if (await home.isVisible()) {
    if (page.viewportSize()!.width < 1100) await page.getByRole('button', { name: '展开侧栏' }).click()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '同步', exact: true }).click()
  }
  if (!(await page.getByLabel('服务器地址').isVisible())) await summary.click()
}

async function switchServer(page: Page, address: string) {
  await openConnection(page)
  await page.getByLabel('服务器地址').fill(address)
  const token = page.getByLabel('VERAFOLIO_ACCESS_TOKEN')
  await expect(token).toHaveValue('')
  if (address === server) await token.fill(process.env.VERAFOLIO_TEST_AUTH_TOKEN!)
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('button', { name: '检查并连接' }).click(),
  ])
}

test('connection settings recover from a failed start and check credentials before switching', async ({
  page,
}, info) => {
  await page.route('**/api/spaces', (route) => route.abort('connectionrefused'), { times: 1 })
  await page.goto('/')
  const address = page.getByLabel('服务器地址')
  const token = page.getByLabel('VERAFOLIO_ACCESS_TOKEN')
  await expect(address).toBeVisible()
  await address.fill(server + '/')
  await expect(token).toHaveAttribute('type', 'password')
  await token.fill('wrong')
  const connect = page.getByRole('button', { name: '检查并连接' })
  await connect.click()
  await expect(page.getByText('访问令牌无效，请检查 VERAFOLIO_ACCESS_TOKEN。')).toBeVisible()
  await page.screenshot({ path: info.outputPath('connection-check.png') })
  await token.fill(process.env.VERAFOLIO_TEST_AUTH_TOKEN!)
  const catalog = page.waitForResponse(server + '/api/spaces')
  await connect.click()
  await expect(page.getByRole('banner')).toContainText('408')
  expect((await catalog).ok()).toBe(true)
  await page.reload()
  await expect(page.getByRole('banner')).toContainText('408')
  await openConnection(page)
  await expect(address).toHaveValue(server)
})

test('desktop distinguishes a local server from a remote one without opening settings', async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(page.viewportSize()!.width < 1100, 'Desktop server indicator')
  await page.goto('/')
  const top = page.locator('.om-topbar')
  const remote = 'https://study.test'
  await page.route(remote + '/api/**', async (route) => {
    const response = await request.get(new URL(route.request().url()).pathname)
    await route.fulfill({ response, headers: { 'Access-Control-Allow-Origin': baseURL! } })
  })
  for (const [address, label] of [[server, '本地服务'], [remote, '远端服务']]) {
    await switchServer(page, address)
    await expect(top.getByText(label)).toBeInViewport()
    await expect(page.getByLabel('服务器地址')).not.toBeVisible()
    expect((await top.boundingBox())!.height).toBe(52)
    await openConnection(page)
    await expect(page.getByRole('region', { name: '后端连接与同步' })).toContainText(label)
    await openRightTab(page, 'AI 解析与图解')
  }
})

test('reject unsafe addresses and require trust for each plaintext token destination', async ({
  page,
  baseURL,
}, info) => {
  await page.goto('/')
  await openConnection(page)
  const address = page.getByLabel('服务器地址')
  const token = page.getByLabel('VERAFOLIO_ACCESS_TOKEN')
  const connect = page.getByRole('button', { name: '检查并连接' })
  const lan = 'http://study.test:8000'
  const checked: string[] = []
  await page.route('**/api/health', async (route) => {
    checked.push(route.request().url())
    await route.fulfill({
      status: 307,
      headers: { 'Access-Control-Allow-Origin': baseURL!, location: baseURL + '/api/health' },
    })
  })
  for (const value of ['file:///local', 'https://account@server.test', lan + '?key=test', lan + '/path']) {
    await address.fill(value)
    await connect.click()
    await expect(page.getByRole('alert')).toContainText('请填写 http 或 https 服务器地址')
  }
  await address.fill(lan)
  await token.fill('temporary')
  await expect(connect).toBeDisabled()
  const trust = page.getByRole('checkbox', { name: /明文/ })
  await trust.check()
  await expect(connect).toBeEnabled()
  await address.fill('http://other.test')
  await expect(token).toHaveValue('')
  await address.fill(lan)
  await token.fill('temporary')
  await expect(trust).not.toBeChecked()
  await trust.check()
  await page.screenshot({ path: info.outputPath('plaintext-warning.png') })
  await connect.click()
  await expect(page.getByRole('alert')).toContainText('连接失败')
  expect(checked).toEqual([lan + '/api/health'])
  await expect(page.getByRole('banner')).toContainText('408')
})

test('a settings read failure never silently sends work to the default server', async ({ page, baseURL }) => {
  await page.goto('/')
  await switchServer(page, server)
  await expect(page.getByRole('banner')).toContainText('408')
  await page.addInitScript(() => {
    Object.defineProperty(indexedDB, 'open', {
      value: () => { throw new DOMException('Storage disabled', 'SecurityError') },
    })
  })
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith(baseURL + '/api/')) requests.push(request.url())
  })
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('无法读取本机连接设置')
  await expect(page.getByLabel('服务器地址')).toBeHidden()
  await page.getByText('连接设置', { exact: true }).click()
  await expect(page.getByRole('banner')).toHaveCount(0)
  await page.getByLabel('服务器地址').fill(server)
  await page.getByLabel('VERAFOLIO_ACCESS_TOKEN').fill(process.env.VERAFOLIO_TEST_AUTH_TOKEN!)
  await page.getByRole('button', { name: '检查并连接' }).click()
  await expect(page.getByRole('banner')).toContainText('408')
  await expect(page.getByText(/本次临时连接/)).toBeVisible()
  expect(requests).toEqual([])
})

test('step explanations and tutor answers both stream from the private server', async ({ page, request }) => {
  const headers = { Authorization: 'Bearer ' + process.env.VERAFOLIO_TEST_AUTH_TOKEN }
  const created = await request.post(server + '/api/spaces', {
    headers,
    data: { subject: '跨端学习', chapter: '循环队列' },
  })
  const { id } = await created.json()
  const space = server + '/api/spaces/' + id
  try {
    await request.post(space + '/documents', {
      headers,
      data: { name: '学习笔记', text: '循环队列\n队列长度可用下标差表示。' },
    })
    await page.goto('/')
    await switchServer(page, server)
    const step = page.waitForResponse('**/steps/*')
    await page.getByRole('button', { name: '查看推导' }).click()
    expect(new URL((await step).url()).origin).toBe(server)
    await expect(page.getByText(/依次插入 1、2、3 后/)).toBeVisible()
    await page.getByLabel('切换学习空间').selectOption(id)
    const tutor = page.getByRole('region', { name: 'AI 辅导' })
    await tutor.getByLabel('向 AI 追问').fill('队列长度')
    await tutor.getByRole('button', { name: '预览外发' }).click()
    await openRightTab(page, '记忆与同步')
    const pending = page.getByRole('region', { name: '待外发片段' })
    await expect(pending).toContainText('队列长度可用下标差表示。')
    await openPane(page, '学习主区')
    const reply = page.waitForResponse('**/tutor/stream')
    await tutor.getByRole('button', { name: '授权并发送' }).click()
    expect((await reply).url()).toBe(space + '/tutor/stream')
    await openRightTab(page, '记忆与同步')
    await expect(pending).toHaveCount(0)
    await openPane(page, '学习主区')
    await expect(tutor).toContainText('根据原文，队列长度可用下标差表示。')
  } finally {
    await request.delete(space, { headers })
  }
})

test('different servers with the same Space ID isolate offline drafts and catalog deletion', async ({
  page,
  context,
  baseURL,
}) => {
  await page.goto('/')
  await chooseStudyMode(page, '直接测')
  const sheet = page.getByLabel('批量作答')
  await page.route('**/draft', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await sheet.fill('D,?,A')
  await expect(page.getByRole('status')).toContainText('尚未保存')

  await switchServer(page, server)
  await expect(page.getByRole('banner')).toContainText('408')
  await page.route(server + '/api/spaces', (route) => route.abort('internetdisconnected'), { times: 1 })
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('无法打开学习空间')
  await expect(sheet).toHaveCount(0)
  await page.reload()
  await chooseStudyMode(page, '直接测')
  await sheet.fill('跳,C')
  await expect(page.getByRole('status')).toHaveText('已保存')
  const fresh = await context.newPage()
  await fresh.goto('/')
  await expect(fresh.getByRole('alert')).toContainText('访问令牌无效')
  await expect(fresh.getByLabel('批量作答')).toHaveCount(0)
  await fresh.close()
  await page.getByRole('button', { name: '回到讲解' }).click()
  await openPane(page, '资料与目录')
  await expect(page.getByRole('navigation', { name: '本章目录' })).toBeVisible()
  await page.route(server + '/api/spaces', async (route) => {
    await route.fulfill({ response: await route.fetch(), json: [] })
  }, { times: 1 })
  await page.reload()
  await expect(page.getByRole('button', { name: '新建空间' })).toBeVisible()

  await page.route(baseURL + '/api/spaces', (route) => route.abort('internetdisconnected'), { times: 1 })
  const check = page.waitForRequest(baseURL + '/api/health')
  await switchServer(page, baseURL!)
  expect(await (await check).headerValue('authorization')).toBeNull()
  await expect(sheet).toHaveValue('D,?,A')
  await expect(page.getByRole('status')).toContainText('尚未保存')
  await page.getByRole('button', { name: '重试保存' }).click()
  await expect(page.getByRole('status')).toHaveText('已保存')
  await expect(page.getByText(/离线作答中/)).toHaveCount(0)
  await page.getByRole('button', { name: '回到讲解' }).click()
  await openPane(page, '资料与目录')
  await expect(page.getByRole('navigation', { name: '本章目录' })).toBeVisible()
})

test('remove only confirmed study history while preserving the current draft', async ({ page }, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await switchServer(page, server)
  await chooseStudyMode(page, '直接测')
  const sheet = page.getByLabel('批量作答')
  await sheet.fill('A,C,D,C,B')
  await button('确认交卷').click()
  const summary = page.getByRole('region', { name: '交卷摘要' })
  await expect(summary).toContainText('共 5 题')
  await openDataManagement(page)
  await button('清空学习记录').press('Enter')
  await expect(page.getByText(/保留资料和未交卷草稿/)).toBeVisible()
  await button('取消删除').press('Enter')
  await page.keyboard.press('Escape')
  await openRightTab(page, '掌握进度')
  await expect(summary).toContainText('共 5 题')
  await button('重新作答').click()
  await sheet.fill('A，B?，C')
  await expect(page.getByRole('status')).toHaveText('已保存')
  await openDataManagement(page)
  await button('清空学习记录').click()
  const confirm = button('永久删除学习记录')
  await confirm.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('remove-history.png') })
  await confirm.press('Enter')
  await button('立即执行').press('Enter')
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText('已删除本空间的学习记录。')).toBeVisible()
  await page.keyboard.press('Escape')
  await openPane(page, '学习主区')
  await expect(sheet).toHaveValue('A，B?，C')
  await page.reload()
  await expect(sheet).toHaveValue('A，B?，C')
  await sheet.fill('A,B,D,C,B')
  await button('确认交卷').click()
  await expect(summary).toContainText('共 5 题')
  await openPane(page, '学习主区')
  await expect(page.getByText('查看往期作答')).toHaveCount(0)
  await openDataManagement(page)
  await button('清空学习记录').click()
  await confirm.press('Enter')
  await button('立即执行').press('Enter')
  await page.keyboard.press('Escape')
  await openPane(page, '学习主区')
  await expect(sheet).toHaveValue('')
  await page.reload()
  await expect(sheet).toHaveValue('')
  await expect(summary).toHaveCount(0)
  await button('回到讲解').click()
  await openPane(page, '资料与目录')
  await expect(page.getByRole('navigation', { name: '本章目录' })).toBeVisible()
})

test('reject removing history during a sprint and preserve its hidden quiz answers', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await switchServer(page, server)
  await chooseStudyMode(page, '直接测')
  const sheet = page.getByLabel('批量作答')
  await sheet.fill('B,A,跳')
  await expect(page.getByRole('status')).toHaveText('已保存')
  await openSprint(page)
  await button('还剩 10 分钟').click()
  await button('开始冲刺').click()
  await expect(button('退出冲刺')).toBeVisible()
  await openDataManagement(page)
  await button('清空学习记录').click()
  await button('永久删除学习记录').click()
  await button('立即执行').click()
  await expect(page.getByRole('alert')).toContainText('请先退出冲刺')
  await button('取消删除').click()
  await page.keyboard.press('Escape')
  await button('退出冲刺').click()
  await openPane(page, '学习主区')
  await expect(sheet).toHaveValue('B,A,跳')
  await button('回到讲解').click()
  await openPane(page, '资料与目录')
  await expect(page.getByRole('navigation', { name: '本章目录' })).toBeVisible()
})

test('an offline practice selection stays local after a failed sync and after reload', async ({ page, context }) => {
  await page.goto('/')
  await switchServer(page, server)
  await chooseStudyMode(page, '逐题练')
  const card = page.getByRole('region', { name: '变式练习' })
  const option = card.getByRole('radio').first()
  const panel = page.getByRole('region', { name: '后端连接与同步' })
  await expect(option).toBeVisible()
  await context.setOffline(true)
  await option.check()
  await expect(card.getByRole('status')).toContainText('尚未保存到服务器，本机已保留草稿')
  await openRightTab(page, '记忆与同步')
  await expect(panel).toContainText('练习 · 离线暂存')
  await context.setOffline(false)
  await expect(panel).toContainText('练习 · 未同步')
  await page.reload()
  await expect(option).toBeChecked()
  await expect(card.getByRole('status')).toContainText('本机已保留草稿')
  await context.setOffline(true)
  await openRightTab(page, '记忆与同步')
  await expect(panel).toContainText('练习 · 离线暂存')
  await context.setOffline(false)
  await panel.getByRole('button', { name: '返回练习重试' }).click()
  await expect(card.getByRole('button', { name: '重试保存' })).toBeFocused()
})

test('a practice selection survives server storage failure and retries without submission', async ({ page }) => {
  await page.goto('/')
  await switchServer(page, server)
  await chooseStudyMode(page, '逐题练')
  const card = page.getByRole('region', { name: '变式练习' })
  const option = card.getByRole('radio').nth(2)
  await expect(option).toBeVisible()
  await page.route(server + '/api/spaces/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    await route.fulfill({
      status: 503,
      headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin },
    })
  })
  await option.check()
  await expect(card.getByRole('status')).toContainText('尚未保存')
  await expect(option).toBeChecked()
  await page.reload()
  await expect(option).toBeChecked()
  await expect(card.getByRole('status')).toContainText('尚未保存')
  await openRightTab(page, '记忆与同步')
  const panel = page.getByRole('region', { name: '后端连接与同步' })
  await expect(panel).toContainText('本地服务')
  await expect(panel).toContainText('练习 · 未同步')
  await panel.getByRole('button', { name: '返回练习重试' }).click()
  await expect(card.getByRole('button', { name: '重试保存' })).toBeFocused()
  await expect(card.getByRole('button', { name: '重试保存' })).toBeInViewport()
  await page.unroute(server + '/api/spaces/*')
  await card.getByRole('button', { name: '重试保存' }).click()
  await expect(card.getByRole('status')).toContainText('已保存')
  await openRightTab(page, '记忆与同步')
  await expect(panel).toContainText('练习 · 已同步')
  await expect(panel.getByRole('button', { name: '返回练习重试' })).toHaveCount(0)
  await page.reload()
  await expect(option).toBeChecked()
  await expect(card.getByRole('button', { name: '提交本题' })).toBeEnabled()
  await expect(card.getByText(/标准答案/)).toHaveCount(0)
})

test('an offline practice selection denied local storage never reports a saved draft', async ({ page, context }) => {
  await page.goto('/')
  await switchServer(page, server)
  await chooseStudyMode(page, '逐题练')
  const card = page.getByRole('region', { name: '变式练习' })
  const option = card.getByRole('radio').nth(1)
  await expect(option).toBeVisible()
  await context.setOffline(true)
  await page.evaluate(() => {
    Object.defineProperty(indexedDB, 'open', {
      configurable: true,
      value: () => { throw new DOMException('Storage disabled', 'SecurityError') },
    })
    window.addEventListener('online', () => Reflect.deleteProperty(indexedDB, 'open'), { once: true })
  })
  await option.check()
  await expect(card.getByRole('status')).toContainText('尚未保存，本机存储不可用')
  await expect(option).toBeChecked()
  await openRightTab(page, '记忆与同步')
  const panel = page.getByRole('region', { name: '后端连接与同步' })
  await expect(panel).toContainText('练习 · 未同步')
  await expect(panel).toContainText('本机存储不可用')
  await expect(panel).not.toContainText(/离线暂存|本机已保留草稿/)
  await context.setOffline(false)
  await panel.getByRole('button', { name: '返回练习重试' }).click()
  await card.getByRole('button', { name: '重试保存' }).click()
  await expect(card.getByRole('status')).toContainText('已保存')
  await expect(option).toBeChecked()
})
