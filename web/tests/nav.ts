import { expect, type Locator, type Page } from '@playwright/test'

export async function openPane(page: Page, pane: '资料与目录' | '学习主区' | '解析与进度' | 'Sources' | 'Study' | 'Insights') {
  if (page.viewportSize()!.width < 1100) {
    const btn = page.getByRole('group', { name: /^(工作区切换|Workbench panes)$/ }).getByRole('button', { name: pane })
    if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click()
  }
}

export async function openStudyTool(page: Page, name: string) {
  const en = await page.locator('html').getAttribute('lang') === 'en-US'
  await openPane(page, en ? 'Sources' : '资料与目录')
  await page.getByRole('button', { name: en ? 'Study tools' : '学习工具', exact: true }).click()
  await page.getByRole('button', { name, exact: true }).click()
}

export async function openSettings(page: Page) {
  if (page.viewportSize()!.width < 1100) {
    await page.getByRole('group', { name: /^(工作区切换|Workbench panes)$/ })
      .getByRole('button', { name: /^(资料与目录|Sources)$/ }).click()
  }
  await page.getByRole('button', { name: /^(设置|Settings)$/ }).click()
}

export async function closeSettings(page: Page, via: 'Escape' | 'button') {
  if (via === 'Escape') await page.keyboard.press('Escape')
  else await page.getByRole('button', { name: /^(关闭设置|Close settings)$/ }).click()
  await expect(page.getByRole('button', { name: /^(设置|Settings)$/ })).toBeFocused()
}

export async function openDataManagement(page: Page) {
  await openSettings(page)
  await page.getByRole('button', { name: '数据管理' }).click()
}

export async function openSync(page: Page, destination: '同步中心' | 'WebDAV / S3' | '离线归档') {
  await openSettings(page)
  const settings = page.getByRole('region', { name: '个人设置' })
  await settings.getByRole('button', { name: '同步', exact: true }).click()
  await settings.getByText(destination, { exact: true }).click()
  return settings
}

export async function openRightTab(page: Page, tab: 'AI 解析与图解' | '掌握进度' | '记忆与同步') {
  await openPane(page, '解析与进度')
  const el = page.getByRole('tablist', { name: '右栏功能切换' }).getByRole('tab', { name: tab })
  if ((await el.getAttribute('aria-selected')) !== 'true') await el.click()
}

export async function openStudyActions(page: Page) {
  if (page.viewportSize()!.width >= 1100) return
  const more = page.getByRole('button', { name: /^(更多学习操作|More study actions)$/ })
  if ((await more.getAttribute('aria-expanded')) === 'false') await more.click()
}

export async function chooseStudyMode(page: Page, name: '直接测' | '逐题练' | '先学后测' | 'Quiz now') {
  await openStudyActions(page)
  await page.getByRole('group', { name: /^(学习模式|Study mode)$/ }).getByRole('button', { name, exact: true }).click()
}

export async function openScope(page: Page) {
  await openStudyActions(page)
  const trigger = page.getByRole('button', { name: /当前范围/ })
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
}

export async function expectSampleScope(page: Page) {
  await openScope(page)
  const units = page.getByRole('list', { name: '学科覆盖范围' })
  await expect(units.getByRole('listitem')).toHaveText([
    /已覆盖\s*数据结构 · 栈与队列/,
    /未覆盖\s*计算机组成原理/,
    /未覆盖\s*操作系统/,
    /未覆盖\s*计算机网络/,
  ])
  const labels = units.getByText(/^(已覆盖|未覆盖)$/)
  await expect(labels).toHaveCount(4)
  for (const label of await labels.all()) {
    await expect(label).toBeVisible()
    expect((await label.boundingBox())!.width).toBeGreaterThan(20)
  }
}

export async function openSprint(page: Page) {
  await openStudyActions(page)
  const trigger = page.getByRole('button', { name: '10 分钟冲刺', exact: true })
  if ((await trigger.getAttribute('aria-pressed')) !== 'true') await trigger.click()
}

export async function pick(field: Locator, value: string | {label: string} | {index: number}) {
  if (await field.getAttribute('aria-expanded') !== 'true') await field.click()
  const options = field.page().getByRole('listbox')
  if (typeof value === 'string') await options.locator(`[role="option"][data-value="${value}"]`).click()
  else if ('index' in value) await options.getByRole('option').nth(value.index).click()
  else await options.getByRole('option', {name: value.label, exact: true}).click()
}
