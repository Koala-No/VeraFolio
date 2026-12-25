import { pick, chooseStudyMode, openSettings, openPane } from './nav'
import { expect, test, type Locator } from '@playwright/test'

async function checkTools(surface: Locator, tools: string[]) {
  const boxes = await Promise.all(tools.map(async name => {
    const button = surface.getByRole('button', { name, exact: true })
    await expect(button).toBeInViewport({ ratio: 1 })
    return button.evaluate(node => node.getBoundingClientRect().toJSON())
  }))
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.top).toBe(boxes[0].top)
  }
  const page = (await surface.locator('canvas').boundingBox())!
  const status = (await surface.locator('.ink-mode').boundingBox())!
  expect(status.y).toBeGreaterThanOrEqual(boxes[0].bottom)
  expect(status.y - boxes[0].bottom).toBeLessThanOrEqual(12)
  const gap = page.y - status.y - status.height
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(12)
  if (surface.page().viewportSize()!.width === 360) {
    expect(boxes[0].left).toBe(page.x)
    expect(boxes.at(-1).right).toBe(page.x + page.width)
  }
}

test('Passage ink tools share one line before the text in both languages', async ({ page }) => {
  await page.goto('/')
  const ink = page.getByRole('group', { name: '手写批注' })
  await expect(ink).toContainText('已保存 0 笔')
  await ink.getByRole('button', { name: '手写批注' }).press('Enter')
  await checkTools(ink, ['滚动', '钢笔', '荧光笔', '橡皮', '手指书写', '撤销'])
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  await openPane(page, 'Study')
  const passage = page.getByRole('group', { name: 'Passage ink' })
  await checkTools(passage, ['Scroll', 'Pen', 'Highlight', 'Eraser', 'Finger drawing', 'Undo'])
  await passage.getByRole('button', { name: 'Highlight' }).press('Enter')
  await expect(passage.getByText('Highlight · Mouse and pen only')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('passage.png') })
})

test('Scratchpad shows the active tool and ignores touch until finger drawing is enabled', async ({ page }) => {
  await page.goto('/')
  await chooseStudyMode(page, '直接测')
  const toggle = page.getByRole('button', { name: '演算草稿纸', exact: true }).first()
  await toggle.click()
  const pad = page.getByRole('group', { name: '演算草稿纸' })
  await expect(pad).toContainText('已保存 0 笔')
  const canvas = pad.locator('canvas')
  const finger = pad.getByRole('button', { name: '手指书写' })
  await expect(pad.getByText('钢笔 · 仅鼠标和触控笔')).toBeVisible()
  const tap = () => canvas.evaluate(c => {
    const { x, y } = c.getBoundingClientRect()
    for (const type of ['pointerdown', 'pointerup']) {
      c.dispatchEvent(new PointerEvent(type, { pointerId: 3, pointerType: 'touch', bubbles: true,
        clientX: x + 20, clientY: y + 15 }))
    }
  })
  await tap()
  await expect(pad.getByRole('button', { name: '撤销' })).toBeDisabled()
  await pad.getByRole('button', { name: '橡皮' }).press('Tab')
  await expect(finger).toBeFocused()
  await expect(finger).toHaveCSS('outline-style', 'solid')
  await finger.press('Space')
  await expect(pad.getByText('钢笔 · 手指书写已开启')).toBeVisible()
  await tap()
  await expect(pad).toContainText('已保存 1 笔')
  await finger.click()
  await expect(pad).toContainText('书写已关闭')
  await expect(canvas).toHaveCSS('pointer-events','none')
  await canvas.evaluate(node => {
    for (const pointerType of ['pen','mouse','touch'])
      for (const type of ['pointerdown','pointerup'])
        node.dispatchEvent(new PointerEvent(type, { pointerId: 4, pointerType, bubbles:true }))
  })
  await expect(pad).toContainText('已保存 1 笔')
  const clear = pad.getByRole('button', { name: '清空', exact: true })
  const sheet = (await canvas.boundingBox())!
  expect((await clear.boundingBox())!.y).toBeGreaterThanOrEqual(sheet.y + sheet.height)
  await toggle.click()
  await expect(pad).toBeHidden()
  await expect(toggle).toBeFocused()
})

test('Repeating Redo never hits Clear after restoring the final stroke', async ({ page }) => {
  await page.goto('/')
  const ink = page.getByRole('group', { name: '手写批注' })
  const button = (name: string) => ink.getByRole('button', { name, exact: true })
  await button('手写批注').click()
  await button('钢笔').click()
  await ink.locator('canvas').click()
  await button('撤销').click()
  const redo = button('重做')
  await redo.scrollIntoViewIfNeeded()
  const { x, y, width, height } = (await redo.boundingBox())!
  const repeat = () => page.mouse.click(x + width / 2, y + height / 2)
  await repeat()
  await expect(ink).toContainText('已保存 1 笔')
  await repeat()
  await expect(button('清空')).toBeEnabled()
  await expect(ink).toContainText('已保存 1 笔')
})
