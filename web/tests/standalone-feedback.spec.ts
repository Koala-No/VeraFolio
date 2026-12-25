import { expect, test, type Page } from '@playwright/test'
import { pick, openStudyActions, openPane, openSettings } from './nav'

async function english(page: Page) {
  await page.goto('/')
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  await openPane(page, 'Sources')
}

test('source search opens on demand and Escape returns focus without losing the question', async ({ page }) => {
  await english(page)
  const materials = page.getByRole('region', { name: 'Study materials' })
  await materials.locator('input[data-import]').setInputFiles({
    name: '花卉.md', mimeType: 'text/markdown', buffer: Buffer.from('Garden plants and flowers'),
  })
  const file = materials.getByRole('button', { name: /花卉.md/ })
  await expect(file).toBeVisible()
  const query = materials.getByRole('textbox', { name: 'Search sources' })
  await expect(query).toBeHidden()
  const toggle = materials.getByRole('button', { name: 'Search materials' })
  await expect(toggle).toHaveAttribute('title', 'Search materials')
  await toggle.press('Enter')
  await expect(query).toBeFocused()
  await query.fill('flowers')
  await query.press('Escape')
  await expect(toggle).toBeFocused()
  await expect(query).toBeHidden()
  await toggle.press('Space')
  await expect(query).toHaveValue('flowers')
  await query.press('Enter')
  await expect(materials.getByRole('region', { name: 'Source citation' }).first()).toContainText('Garden plants')
  await toggle.click()
  await expect(materials.getByRole('region', { name: 'Source citation' })).toBeHidden()
  await file.press('Enter')
  await expect(materials.getByText('Ready · 1 unit · 0 figures · 1 indexed chunk', { exact: true })).toBeVisible()
})

test('question entry keeps choices across type changes and explains an invalid answer in English', async ({ page }) => {
  await page.goto('/')
  await openStudyActions(page)
  await page.getByRole('button', { name: '新建空间' }).click()
  await page.getByLabel('学科名称').fill('植物')
  await page.getByLabel('当前章节').fill('花卉')
  await page.getByRole('button', { name: '创建并进入' }).click()
  await expect(page.getByRole('heading', { name: '花卉' })).toBeVisible()
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  await openPane(page, 'Sources')
  await page.locator('input[data-import]').setInputFiles({
    name: '花卉.md', mimeType: 'text/markdown', buffer: Buffer.from('蒲公英属于菊科。'),
  })
  await expect(page.locator('[data-document]')).toBeVisible()
  await openPane(page, 'Study')
  const entry = page.getByText('Add a question from this page')
  await entry.press('Enter')
  const form = page.getByRole('form', { name: 'Add a question' })
  const choices = form.getByLabel('Four choices')
  const confirmation = form.getByRole('checkbox')
  const save = form.getByRole('button', { name: 'Save question' })
  await form.getByLabel('Question', { exact: true }).fill('蒲公英属于哪一科？')
  await choices.fill('菊科\n豆科\n兰科')
  await pick(form.getByLabel('Answer key'), 'A')
  await confirmation.check()
  await save.click()
  await expect(form.getByRole('alert')).toContainText('four distinct choices')
  await pick(form.getByLabel('Question type'), 'judge')
  await expect(confirmation).not.toBeChecked()
  await expect(choices).toBeHidden()
  await pick(form.getByLabel('Question type'), 'choice')
  await expect(choices).toHaveValue('菊科\n豆科\n兰科')
  await choices.fill('菊科\n豆科\n兰科\n百合科')
  await pick(form.getByLabel('Answer key'), 'A')
  await expect(save).toBeDisabled()
  await confirmation.check()
  await save.press('Enter')
  await expect(form.getByRole('status')).toContainText('Question saved')
  await expect(choices).toHaveValue('')
})

test('import retries keep the file name and explain an empty file in the current interface language', async ({ page }) => {
  await english(page)
  await page.getByRole('button', { name: 'Import materials' }).click()
  await page.locator('input[data-import]').setInputFiles({ name: '空白.md', mimeType: 'text/markdown', buffer: Buffer.alloc(0) })
  const failed = page.locator('[data-stage=failed]')
  await expect(failed).toContainText('空白.md')
  await expect(failed.getByRole('alert')).toHaveText('Import failed (attempt 1) · Choose a UTF-8 text file with some content.')
  await failed.getByRole('button', { name: 'Retry' }).press('Enter')
  await expect(failed.getByRole('alert')).toContainText('attempt 2')
  await openSettings(page)
  await pick(page.getByLabel('Interface language'), 'zh-CN')
  await page.keyboard.press('Escape')
  await expect(failed.getByRole('alert')).toHaveText('第 2 次导入失败 · 请提供含有正文的 UTF-8 文本。')
  await failed.getByRole('button', { name: '移除' }).click()
  await expect(failed).toHaveCount(0)
})

test('each failed import explains how to fix its own format', async ({ page }) => {
  await english(page)
  await page.locator('input[data-import]').setInputFiles([
    { name: '讲义.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('broken') },
    { name: '导图.mm', mimeType: 'application/xml', buffer: Buffer.from('<map><node TEXT=""/></map>') },
    { name: '笔记.xyz', mimeType: 'application/octet-stream', buffer: Buffer.from('Unsupported') },
  ])
  const failed = page.locator('[data-stage=failed]')
  await expect(failed.getByRole('alert')).toHaveText([
    'Import failed (attempt 1) · The file is incomplete. Export it again and retry.',
    'Import failed (attempt 1) · Give each mind map node a title and retry.',
    'Import failed (attempt 1) · Unsupported format. Check the file extension.',
  ])
  await failed.first().getByRole('button', { name: 'Remove' }).click()
  await expect(failed).toHaveCount(2)
  await expect(failed.first()).toContainText('导图.mm')
})

test('paste validation follows language changes without replacing the draft or translating its contents', async ({ page }) => {
  await english(page)
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Import materials' }).click()
  await dialog.getByRole('button', { name: 'Paste text' }).click()
  const title = '请提供含有正文的 UTF-8 文本。'
  await dialog.getByLabel('Source name').fill(title)
  await dialog.getByLabel('Source text').fill('  ')
  await dialog.getByRole('button', { name: 'Import text' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Not saved. Enter a source name and some text.')
  await page.keyboard.press('Escape')
  await openSettings(page)
  await pick(page.getByLabel('Interface language'), 'zh-CN')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '导入资料' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('尚未保存。请填写资料名称和正文')
  await expect(dialog.getByLabel('资料名称')).toHaveValue(title)
  await expect(dialog.getByLabel('资料正文')).toHaveValue('  ')
  await dialog.getByLabel('资料正文').fill('正文')
  await dialog.getByRole('button', { name: '导入文字' }).click()
  await expect(dialog).toBeHidden()
  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-document]')).toContainText(title)
  await expect(page.getByRole('region', { name: 'Study materials' }).getByRole('alert')).toHaveCount(0)
})
