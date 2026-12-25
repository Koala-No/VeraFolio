import { expect, test } from '@playwright/test'
import { lessons } from './formats'
import { pick, openStudyActions, openPane, openSettings } from './nav'

for (const en of [false, true]) {
  test(`theme palettes preserve opaque reading surfaces (${en ? 'en' : 'zh'})`, async ({ page }, info) => {
    await page.goto('/')
    await openSettings(page)
    if (en) await pick(page.getByLabel('界面语言'), 'en-US')
    const colors = new Set<string>()
    for (const label of en ? ['Cream', 'Snow', 'Glass', 'Dark'] : ['奶油', '雪白', '玻璃', '深色']) {
      await page.getByRole('button', { name: en ? 'Appearance' : '外观', exact: true }).click()
      await page.getByRole('button', { name: label, exact: true }).click()
      await page.keyboard.press('Escape')
      await page.reload()
      const paper = page.getByRole('article').locator('.ink-page').first()
      await expect(paper).toHaveCSS('background-color', /^rgb\(/)
      colors.add(await page.locator('html').evaluate(e => getComputedStyle(e).backgroundColor))
      await page.screenshot({ path: info.outputPath(label + '.png') })
      await openSettings(page)
    }
    expect(colors.size).toBe(4)
  })
}

test('reader controls adapt to pane width and reset every preference', async ({ page }, info) => {
  await page.goto('/')
  const show = page.getByRole('button', { name: '阅读设置' }).first()
  await expect(show).toBeVisible()
  await show.click()
  const size = page.getByRole('slider', { name: '字号' })
  const measure = page.getByRole('slider', { name: '行宽' })
  const paper = page.getByRole('article').locator('.ink-page')
  const body = paper.getByRole('paragraph').first()
  await size.press('End')
  await measure.press('End')
  await pick(page.getByLabel('正文字体'), 'sans')
  await pick(page.getByLabel('纸张颜色'), 'cream')
  await expect(body).toHaveCSS('font-family', /Anthropic Sans Web Text.*Noto Sans SC/)
  await expect(body).toHaveCSS('font-size', '24px')
  await expect(paper).toHaveCSS('background-color', 'rgb(255, 249, 234)')
  await expect(measure).toHaveValue('104')
  if (info.project.name === 'desktop') {
    const narrow = (await paper.boundingBox())!.width
    await show.focus()
    await page.keyboard.press('Control+b')
    await page.keyboard.press('Control+j')
    await expect.poll(async () => (await paper.boundingBox())!.width).toBeGreaterThan(narrow + 150)
  }
  await page.screenshot({ path: info.outputPath('type.png') })
  await measure.press('Home')
  await expect(measure).toHaveValue('48')
  await page.reload()
  await expect(body).toHaveCSS('font-size', '24px')
  await show.click()
  await expect(measure).toHaveValue('48')
  await page.getByRole('button', { name: '重置阅读设置' }).click()
  await expect(body).toHaveCSS('font-family', /Anthropic Serif Web Text.*Noto Serif SC/)
  await expect(paper).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(body).toHaveCSS('font-size', info.project.name === 'desktop' ? '17px' : '16px')
})

test('selection actions follow the passage or dismiss with a downward touch', async ({ page }, info) => {
  await page.goto('/')
  const body = page.getByRole('article').locator('.ink-page p').first()
  const toolbar = page.getByRole('group', { name: '选区操作' })
  for (const end of [false, true]) {
    await body.evaluate((el, end) => {
      const start = end ? el.textContent.length - 2 : 0
      getSelection()!.setBaseAndExtent(el.firstChild!, start, el.firstChild!, start + 2)
    }, end)
    await expect(toolbar).toBeInViewport({ ratio: 1 })
    const box = (await toolbar.boundingBox())!
    const rect = await page.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON())
    await page.screenshot({ path: info.outputPath('selection-' + end + '.png') })
    if (info.project.name === 'mobile') {
      expect(box.y + box.height).toBeGreaterThan(770)
      const drag = toolbar.getByRole('button', { name: '下拉关闭' })
      for (const [type, clientY] of [['pointerdown', 600], ['pointermove', 660], ['pointerup', 700]] as const)
        await drag.dispatchEvent(type, { pointerId: 1, pointerType: 'touch', clientY })
    } else {
      expect(box.x).toBeLessThanOrEqual(rect.right)
      expect(box.x + box.width).toBeGreaterThanOrEqual(rect.left)
      expect(Math.min(Math.abs(box.y - rect.bottom), Math.abs(box.y + box.height - rect.top))).toBeLessThan(16)
      const pane = page.getByRole('region', { name: '学习主区', exact: true })
      const before = (await pane.boundingBox())!.width
      await page.keyboard.press(end ? 'Control+j' : 'Control+b')
      await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(before)
      await expect.poll(() => toolbar.evaluate(el => {
        const panel = el.getBoundingClientRect()
        const selection = getSelection()!.getRangeAt(0).getBoundingClientRect()
        return panel.left <= selection.right && panel.right >= selection.left &&
          Math.min(Math.abs(panel.top - selection.bottom), Math.abs(panel.bottom - selection.top)) < 16
      })).toBe(true)
      await page.keyboard.press('Escape')
    }
    await expect(toolbar).toHaveCount(0)
  }
})

test.use({ hasTouch: true })

for (const en of [false, true]) {
  test('last line remains visible while opening a selection thread ' + (en ? 'en' : 'zh'), async ({ page }, info) => {
    const last = en ? 'Closing line' : '末行依据'
    await page.goto('/')
    const id = await page.evaluate(async last => {
      const {localRequest} = await import('../src/localVault.ts')
      const {id} = await localRequest<{id:string}>('', 'POST', {subject:'Physics',chapter:'Motion'})
      const text = Array.from({length:42}, (_,i)=>'v = s / t · '+(i+1)).join('\n') + '\n' + last
      await localRequest('/'+id+'/documents', 'POST', {name:'Notes', text})
      return id
    }, last)
    await page.goto('/space/' + id)
    if (en) {
      await openSettings(page)
      await pick(page.getByLabel('界面语言'), 'en-US')
      await page.keyboard.press('Escape')
    }
    await openPane(page, en ? 'Study' : '学习主区')
    const pane = page.getByRole('region', {name:en ? 'Study' : '学习主区', exact:true})
    const passage = pane.getByRole('paragraph').filter({hasText:last})
    const original = await pane.evaluate(el => el.clientHeight)
    const range = await passage.evaluateHandle((el,last) => {
      const text = el.firstChild!
      const selected = document.createRange()
      selected.setStart(text, text.textContent!.length - last.length)
      selected.setEnd(text, text.textContent!.length)
      const pane = el.closest('section[aria-label]')!
      pane.scrollTop += selected.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + 6
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(selected)
      return selected.cloneRange()
    },last)
    const toolbar = page.getByRole('group', {name:en ? 'Selection actions' : '选区操作'})
    await toolbar.getByRole('button', {name:en ? 'Little Tutor' : '微追问'}).click()
    await expect(toolbar.getByRole('blockquote')).toHaveText(last)
    const gap = () => toolbar.evaluate((el,range) => {
      const panel = el.getBoundingClientRect()
      const line = range.getBoundingClientRect()
      const pane = el.closest('section[aria-label]')!.getBoundingClientRect()
      return Math.min(line.top-pane.top, pane.bottom-line.bottom, Math.max(panel.top-line.bottom,line.top-panel.bottom))
    }, range)
    await expect.poll(gap).toBeGreaterThanOrEqual(4)
    await page.screenshot({path:info.outputPath('thread-' + (en ? 'en' : 'zh') + '.png')})
    const query = toolbar.getByLabel(en ? 'Question about the selection' : '选段疑问')
    if (info.project.name === 'mobile') {
      await query.fill(last)
      await page.setViewportSize({width:360,height:380})
      await expect(query).toBeFocused()
      await expect(query).toBeInViewport({ratio:1})
      await expect.poll(gap).toBeGreaterThanOrEqual(4)
      await page.screenshot({path:info.outputPath('typing-' + (en ? 'en' : 'zh') + '.png')})
      await page.setViewportSize({width:360,height:800})
      await expect.poll(gap).toBeGreaterThanOrEqual(4)
      await passage.dispatchEvent('pointerdown',{pointerId:9,pointerType:'touch'})
      await passage.dispatchEvent('pointercancel',{pointerId:9,pointerType:'touch'})
      const before = await pane.evaluate(el => el.scrollTop)
      const offset = await pane.evaluate(async el => {
        el.scrollTop -= 60
        const target = el.scrollTop
        await new Promise<void>(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
        return target
      })
      await expect(toolbar).toBeVisible()
      expect(offset).toBeLessThan(before)
      expect(await pane.evaluate(el => el.scrollTop)).toBe(offset)
    } else {
      for (let i = 0; i < 2; i++) {
        await query.fill('时间为零时如何计算速度？'.repeat(40))
        await query.press('Enter')
        await expect(query).toHaveValue('')
      }
      await expect.poll(gap).toBeGreaterThanOrEqual(4)
      await query.scrollIntoViewIfNeeded()
      await expect(query).toBeInViewport({ ratio: 1 })
      await expect.poll(gap).toBeGreaterThanOrEqual(4)
      await page.screenshot({path:info.outputPath('thread-long.png')})
    }
    if (en && info.project.name === 'mobile') await pane.tap({position:{x:40,y:48}})
    else await page.keyboard.press('Escape')
    await expect(toolbar).toHaveCount(0)
    await expect.poll(() => pane.evaluate(el => el.clientHeight)).toBe(original)
  })
}

test('memory graph follows evidence two hops and filters layers', async ({ page }, info) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const path = '/src/localVault.ts'
    const { localRequest } = await import(path)
    const demo = '/00000000-0000-4000-8000-000000000408'
    for (const mode of [{study_mode:'direct_test'},{restart_batch:'all'}]) {
      const { draft } = await localRequest(demo, 'PATCH', mode)
      await localRequest(demo + '/submissions', 'POST', {...draft, sheet:'A?,A,A,A,A', confirm_submission:true})
    }
  })
  await page.reload()
  await openSettings(page)
  await page.getByText('记忆与技能').click()
  const title = page.getByText('记忆图谱', { exact: true })
  await expect(title).toBeVisible()
  await title.click()
  const graph = page.getByRole('group', { name: '记忆关联图' })
  await expect(graph.getByRole('img', { name: /^L1/ })).toHaveCount(10)
  const names = await graph.getByRole('img').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
  expect(new Set(names).size).toBe(13)
  const point = graph.getByRole('img', { name: /^L1/ }).first()
  expect((await point.boundingBox())!.width).toBeGreaterThanOrEqual(44)
  expect((await point.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  if (info.project.name === 'mobile') await point.tap()
  else await point.hover()
  await expect(graph.locator('line[stroke-width="3"]')).toHaveCount(6)
  const caption = page.getByText((await point.getAttribute('aria-label'))!, {exact: true})
  await expect(caption).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('graph.png') })
  await point.focus()
  await point.press('ArrowRight')
  const next = graph.getByRole('img', { name: /^L1/ }).nth(1)
  await expect(next).toBeFocused()
  await expect(page.getByText((await next.getAttribute('aria-label'))!, {exact: true})).toBeInViewport({ratio:1})
  await page.getByRole('button',{name:'上一个节点'}).tap()
  await expect(point).toBeFocused()
  await page.getByRole('button',{name:'下一个节点'}).tap()
  await expect(next).toBeFocused()
  await page.getByLabel('L1 作答').uncheck()
  await expect(graph.getByRole('img', { name: /^L1/ })).toHaveCount(0)
  await expect(graph.locator('line')).toHaveCount(2)
  const before = (await graph.boundingBox())!.width
  await page.getByRole('button', { name: '放大', exact: true }).click()
  await expect.poll(async () => (await graph.boundingBox())!.width).toBeGreaterThan(before)
  await page.getByRole('button', { name: '重置缩放' }).click()
  await expect.poll(async () => (await graph.boundingBox())!.width).toBe(before)
  await page.getByLabel('L2 学习').uncheck()
  await page.getByLabel('L3 档案').uncheck()
  await expect(graph.getByRole('img')).toHaveCount(0)
  await expect(page.getByText('勾选图层即可显示记录。')).toBeVisible()
  await page.getByLabel('L3 档案').check()
  await expect(graph.getByRole('img',{name:/^L3/})).toHaveCount(1)
})

test('PDF illustration zoom uses only the normalized crop and restores reading focus', async ({ page }, info) => {
  await page.goto('/')
  await openStudyActions(page)
  await page.getByRole('button', { name: '新建空间' }).click()
  await page.getByLabel('学科名称').fill('地理')
  await page.getByLabel('当前章节').fill('潮汐')
  await page.getByRole('button', { name: '创建并进入' }).click()
  await expect(page.getByRole('heading', { name: '潮汐' })).toBeVisible()
  await openPane(page, '资料与目录')
  await page.getByRole('button', {name:'导入资料'}).click()
  await page.locator('input[data-import]').first().setInputFiles(lessons()[3])
  await expect(page.locator('[data-document]').first()).toContainText('1 幅插图')
  await openPane(page, '学习主区')
  const figure = page.getByRole('article').getByRole('img', { name: /lesson.pdf/ })
  await figure.click()
  const dialog = page.getByRole('dialog', { name: /lesson.pdf/ })
  await expect(dialog).toBeVisible()
  const crop = dialog.getByRole('img')
  await expect(crop).toBeVisible()
  const [width, height] = await crop.evaluate((e: HTMLImageElement) => [e.naturalWidth, e.naturalHeight])
  expect(width).toBeGreaterThanOrEqual(512)
  expect(width / height).toBeCloseTo(1.6, 2)
  await page.screenshot({path: info.outputPath('crop.png')})
  const plus = dialog.getByRole('button', {name: '放大', exact: true})
  for (let i = 0; i < 6; i++) await plus.click()
  await expect(plus).toBeDisabled()
  await expect(dialog).toContainText('4×')
  const pan = dialog.getByRole('group')
  const before = await pan.evaluate(el => el.scrollLeft)
  await pan.press('ArrowRight')
  await expect.poll(() => pan.evaluate(el => el.scrollLeft)).toBeGreaterThan(before)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('article').getByRole('button', { name: /lesson.pdf/ })).toBeFocused()
})
