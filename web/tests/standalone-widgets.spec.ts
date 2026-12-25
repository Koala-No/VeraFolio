import { expect, test, type Page } from '@playwright/test'
import { pick, openStudyActions, openPane, openSettings } from './nav'

const paintedPixels = (element: Element) => (element as HTMLCanvasElement).toDataURL()

async function lesson(page: Page, blocks: Record<string, string>) {
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(page.getByRole('banner')).toContainText('408')
  await page.context().setOffline(true)
  await openStudyActions(page)
  await button('新建空间').click()
  await page.getByLabel('学科名称').fill('几何')
  await page.getByLabel('当前章节').fill('面积')
  await button('创建并进入').click()
  await expect(page.getByRole('heading', { name: '面积' })).toBeVisible()
  await openPane(page, '资料与目录')
  await button('导入资料').click()
  await button('粘贴文字').click()
  await page.getByLabel('资料名称').fill('课堂笔记')
  const fences = Object.entries(blocks).map(([kind, raw]) => '```verafolio-' + kind + '\n' + raw + '\n```')
  await page.getByLabel('资料正文').fill(['面积随边长变化。', ...fences, '比较不同边长。'].join('\n'))
  await button('导入文字').click()
  await expect(page.getByText('已导入，请核对学习范围。')).toBeVisible()
  await openPane(page, '学习主区')
  await expect(page.getByRole('article', { name: '学习区' })).toContainText('比较不同边长。')
}

test('offline HTML can calculate, reset and prefill a question only from the sandbox', async ({ page }) => {
  await lesson(page, {
    html: '<label>边长<input type="range" id="a" value="3"></label>' +
      '<input type="checkbox" id="b" aria-label="加倍"><output data-formula="a^2*(1+b)"></output>' +
      '<button type="reset">重置</button><button data-prompt="面积为何加倍？">追问</button>',
  })
  const frame = page.locator('iframe[title="Interactive HTML"]')
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  const body = frame.contentFrame()
  await expect(body.locator('output')).toHaveText('9')
  await body.getByLabel('边长').press('ArrowRight')
  await body.getByLabel('加倍').check()
  await expect(body.locator('output')).toHaveText('32')
  await body.getByText('重置').click()
  await expect(body.locator('output')).toHaveText('9')
  expect(await body.locator('body').evaluate(() => {
    const blocked = (read: () => unknown) => {
      try { read() } catch (error) { return (error as DOMException).name === 'SecurityError' }
      return false
    }
    return [origin, blocked(() => parent.document), blocked(() => localStorage)]
  })).toEqual(['null', true, true])
  await expect(body.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /connect-src 'none'/)
  await body.locator('body').evaluate(() => {
    const data = { version: 1, type: 'appearance', theme: 'dark', lang: 'en-US' }
    dispatchEvent(new MessageEvent('message', { source: parent, origin: 'https://outside.invalid', data }))
    dispatchEvent(new MessageEvent('message', { source: window, origin: new URL(document.referrer).origin, data }))
    dispatchEvent(new MessageEvent('message', { source: parent, origin: new URL(document.referrer).origin,
      data: { ...data, theme: 'custom' } }))
  })
  await expect(body.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(body.locator('label').first()).toHaveCSS('color', 'rgb(55, 53, 47)')
  await expect.poll(() => body.locator('body').evaluate(b => Math.abs(b.getBoundingClientRect().height - innerHeight))).toBeLessThan(3)
  const input = page.getByLabel('向 AI 追问')
  await page.evaluate(() => dispatchEvent(new MessageEvent('message', {
    source: window, origin: 'null', data: { version: 1, type: 'prompt', text: '伪造' },
  })))
  await body.locator('body').evaluate(() => {
    parent.postMessage({ version: 2, type: 'prompt', text: '旧版本' }, '*')
    parent.postMessage({ version: 1, type: 'prompt', text: 'x'.repeat(501) }, '*')
    parent.postMessage({ version: 1, type: 'resize', height: -1 }, '*')
  })
  await expect(input).toHaveCount(0)
  await body.getByText('追问').click()
  await expect(input).toHaveValue('面积为何加倍？')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
})

test('widget controls follow the selected palette independently of the device and reading paper', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await lesson(page, { html: '<label>边长<input id="a" type="range" value="3"></label>' +
    '<label>两个正方形<input type="checkbox" id="b"></label><output data-formula="a^2*(1+b)"></output>' +
    '<button type="reset">重置</button><button data-prompt="面积为何加倍？">追问</button>' })
  const widget = page.frameLocator('iframe[title="Interactive HTML"]')
  const label = widget.locator('label').first()
  await expect(label).toHaveCSS('color', 'rgb(55, 53, 47)')
  for (const control of await widget.locator('label, input[type=range], button').all()) {
    const box = (await control.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  }
  expect((await widget.getByRole('checkbox').boundingBox())!.width).toBeLessThanOrEqual(24)
  await expect(label).toContainText('3')
  await widget.getByRole('slider').press('ArrowRight')
  await expect(label).toContainText('4')
  await widget.getByRole('checkbox').check()
  await expect(widget.locator('output')).toHaveText('32')
  await page.getByRole('button', { name: '阅读设置' }).first().click()
  await pick(page.getByLabel('纸张颜色'), 'mint')
  await page.emulateMedia({ colorScheme: 'light' })
  for (const [theme, color, background] of [
    ['深色', 'rgb(250, 249, 245)', 'rgb(32, 32, 30)'],
    ['奶油', 'rgb(51, 44, 36)', 'rgb(247, 240, 224)'],
    ['雪白', 'rgb(55, 53, 47)', 'rgb(255, 255, 255)'],
    ['玻璃', 'rgb(55, 53, 47)', 'rgb(240, 246, 251)'],
    ['浅色', 'rgb(55, 53, 47)', 'rgb(249, 249, 248)'],
  ]) {
    await openSettings(page)
    await page.getByRole('button', { name: '外观', exact: true }).click()
    await page.getByRole('button', { name: theme, exact: true }).click()
    await page.keyboard.press('Escape')
    await openPane(page, '学习主区')
    await expect(label).toHaveCSS('color', color)
    await expect(widget.locator('body')).toHaveCSS('background-color', background)
    await expect(widget.locator('output')).toHaveText('32')
    await expect(widget.getByRole('checkbox')).toBeChecked()
  }
  await widget.getByRole('button', { name: '重置' }).click()
  await expect(widget.locator('output')).toHaveText('9')
  await widget.getByRole('button', { name: '追问' }).click()
  await expect(page.getByLabel('向 AI 追问')).toHaveValue('面积为何加倍？')
})

test('offline diagrams, plots and invalid blocks coexist without replacing prose', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('verafolio.theme', 'system'))
  await lesson(page, {
    svg: '<svg viewBox="0 0 100 60"><title>面积</title><desc>正方形</desc><rect width="40" height="40" class="accent"/></svg>',
    mermaid: 'mindmap\n  root((Shape))\n    Square\n    Circle',
    chart: '{"type":"line","data":{"labels":["A","B"],"datasets":[{"label":"Area","data":[9,16]}]}}',
    html: '<img src="https://outside.invalid">',
  })
  await expect(page.getByRole('alert').filter({ hasText: '无法显示图示' })).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(3)
  const svg = page.frameLocator('iframe[title="SVG"]')
  await expect(svg.locator('rect')).toHaveCSS('fill', 'rgb(37, 99, 235)')
  const mindmap = page.frameLocator('iframe[title="Mermaid"]')
  await expect(mindmap.locator('svg').first()).toContainText('Square')
  const chart = page.frameLocator('iframe[title="Chart.js"]')
  const canvas = chart.locator('canvas')
  await expect(chart.getByRole('img', { name: /Area/ })).toBeVisible()
  await expect(canvas).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await chart.getByRole('button', { name: 'Area' }).click()
  await expect(chart.getByRole('button', { name: 'Area' })).toHaveAttribute('aria-pressed', 'false')
  const axes = await canvas.evaluate(paintedPixels)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(svg.locator('rect')).toHaveCSS('fill', 'rgb(145, 180, 255)')
  await expect(mindmap.locator('svg').first()).toHaveCSS('background-color', 'rgb(45, 45, 42)')
  await expect(mindmap.locator('path').first()).toHaveCSS('stroke', 'rgb(194, 192, 182)')
  await expect(canvas).toHaveCSS('background-color', 'rgb(45, 45, 42)')
  expect(await canvas.evaluate(paintedPixels)).not.toBe(axes)
  await expect(chart.getByRole('button', { name: 'Area' })).toHaveAttribute('aria-pressed', 'false')
  await chart.getByRole('button', { name: '重置' }).click()
  await expect(chart.getByRole('button', { name: 'Area' })).toHaveAttribute('aria-pressed', 'true')
})

test('changing interface language keeps live diagrams and the author’s own labels', async ({ page }) => {
  await lesson(page, {
    chart: '{"type":"bar","data":{"labels":["A","B"],"datasets":[{"label":"面积","data":[9,16]}]}}',
    svg: '<svg viewBox="0 0 100 60"><title>面积</title><desc>正方形</desc><rect width="40" height="40"/></svg>',
    html: '<label>边长<input id="a" type="range" value="3"></label><output data-formula="a^2"></output>' +
      '<button type="reset">恢复初始值</button><button data-prompt="怎样算面积？">提问</button>',
  })
  const chart = page.frameLocator('iframe[title="Chart.js"]')
  const svg = page.frameLocator('iframe[title="SVG"]')
  const widget = page.frameLocator('iframe[title="Interactive HTML"]')
  const series = chart.getByRole('button', { name: '面积' })
  await series.click()
  await svg.getByRole('button', { name: '放大' }).click()
  await widget.getByLabel('边长').press('ArrowRight')
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  await openPane(page, 'Study')
  await expect(widget.locator('html')).toHaveAttribute('lang', 'en-US')
  await expect(widget.locator('output')).toHaveText('16')
  await expect(series).toHaveAttribute('aria-pressed', 'false')
  await expect(chart.getByRole('img', { name: /面积/ })).toBeVisible()
  await expect(svg.getByRole('button', { name: 'Enlarge' })).toBeVisible()
  expect(await svg.locator('figure').evaluate(f => f.scrollWidth > f.clientWidth)).toBe(true)
  await chart.getByRole('button', { name: 'Reset' }).click()
  await expect(series).toHaveAttribute('aria-pressed', 'true')
  await widget.getByRole('button', { name: '恢复初始值' }).click()
  await expect(widget.locator('output')).toHaveText('9')
  await widget.getByRole('button', { name: '提问' }).click()
  await expect(page.getByLabel('Ask the tutor')).toHaveValue('怎样算面积？')
})

test('GeoGebra point and tangent controls reconstruct the graph and reset locally', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('verafolio.theme', 'system'))
  await lesson(page, { geogebra: JSON.stringify({
    x_min: -4, x_max: 4, y_min: -4, y_max: 4,
    commands: ['A=(1,0)', 'B=(0,1)', 'Circle(A,B)', 'Segment(A,B)', 'Line(A,B)', 'f(x)=x^2', 'Tangent(1,f)'],
  }) })
  const frame = page.frameLocator('iframe[title="GeoGebra"]')
  const point = frame.getByLabel('A · x', { exact: true })
  await expect(point).toHaveValue('1')
  const drawing = frame.locator('canvas')
  await drawing.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('coordinate.png') })
  const before = await drawing.screenshot()
  await point.press('ArrowRight')
  await expect(point).toHaveValue('1.08')
  expect(await drawing.screenshot()).not.toEqual(before)
  await expect(frame.getByText('f′(1) = 2')).toBeVisible()
  await frame.getByLabel('f′ · x').press('ArrowLeft')
  await expect(frame.getByText('f′(0.92) = 1.84')).toBeVisible()
  const light = await drawing.evaluate(paintedPixels)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(drawing).toHaveCSS('background-color', 'rgb(45, 45, 42)')
  expect(await drawing.evaluate(paintedPixels)).not.toBe(light)
  await expect(point).toHaveValue('1.08')
  await expect(frame.getByText('f′(0.92) = 1.84')).toBeVisible()
  await frame.getByRole('button', { name: '重置' }).click()
  await expect(point).toHaveValue('1')
  await expect(frame.getByText('f′(1) = 2')).toBeVisible()
})

test('a diagram in an approved tutor response prefills a draft under an inherited nonce policy', async ({ page }) => {
  let requests = 0
  const reply = ['观察结果。', '```verafolio-html', '<button data-prompt="为什么？">追问</button><button type="reset">重置</button>', '```'].join('\n')
  await page.route('https://widget.example/**', route => {
    const probe = route.request().postDataJSON().messages[0].content === 'Reply OK'
    if (!probe) requests++
    return route.fulfill({ json: { choices: [{ message: { content: probe ? 'OK' : reply } }] } })
  })
  await page.route('/', async route => {
    const response = await route.fetch()
    const nonce = crypto.randomUUID()
    const body = (await response.text()).replace('__TAURI_SCRIPT_NONCE__', nonce)
      .replaceAll('<script ', '<script nonce="' + nonce + '" ')
    await route.fulfill({ response, body, headers: { ...response.headers(),
      'content-security-policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-" + nonce +
        "'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://widget.example ws:; form-action 'none'" } })
  })
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  await openSettings(page)
  const panel = page.getByRole('region', { name: '个人设置' })
  await panel.getByText('模型与检索', { exact: true }).click()
  await panel.getByLabel('服务地址').fill('https://widget.example/v1')
  await panel.getByLabel('主模型').fill('large')
  await panel.getByLabel('任务模型').fill('quick')
  await button('检查并保存').click()
  await expect(panel.getByRole('status')).toHaveText('连接成功，已保存。')
  await button('关闭设置').click()
  await page.reload()
  const input = page.getByLabel('向 AI 追问')
  await input.fill('说明栈与队列。')
  await button('预览外发').click()
  await button('授权并发送').click()
  await page.frameLocator('iframe[title="Interactive HTML"]').getByText('追问').click({ timeout: 5000 })
  await expect(input).toHaveValue('为什么？')
  await expect(input).toBeFocused()
  await lesson(page, { html: '<button data-prompt="为何平方？">追问</button><button type="reset">重置</button>' })
  await page.frameLocator('iframe[title="Interactive HTML"]').getByText('追问').click()
  await expect(input).toHaveValue('为何平方？')
  await expect(input).toBeFocused()
  expect(requests).toBe(1)
})

test('geometry notes cannot allocate unbounded frames in one block', async ({ page }) => {
  const svg = '<svg viewBox="0 0 10 10"><title>A</title><desc>B</desc><circle r="1"/></svg>'
  await lesson(page, { svg: Array(9).fill(svg).join('\n```\n```verafolio-svg\n') })
  await expect(page.locator('iframe')).toHaveCount(8)
  await expect(page.getByRole('alert')).toContainText('8')
})
