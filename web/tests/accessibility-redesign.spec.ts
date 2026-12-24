import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { chooseStudyMode, openStudyActions, openPane, openDataManagement } from './nav'

const HANDOFF_VIEWPORTS = [
  { name: 'mobile-compact', width: 360, height: 800 },
  { name: 'mobile-standard', width: 390, height: 844 },
  { name: 'mobile-large', width: 430, height: 932 },
  { name: 'foldable-small-tablet', width: 600, height: 960 },
  { name: 'tablet-portrait', width: 820, height: 1180 },
  { name: 'tablet-landscape', width: 1024, height: 768 },
  { name: 'laptop', width: 1366, height: 768 },
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'wide', width: 1920, height: 1080 },
] as const

// Restarting opens another draft and hides chapter explanations in the shared 408 fixture.
async function restoreWalkthrough(page: Page) {
  await chooseStudyMode(page, '先学后测')
  await expect(page.getByRole('button', { name: '查看推导' })).toBeVisible()
  await openDataManagement(page)
  await page.getByRole('button', { name: '清空学习记录', exact: true }).click()
  await page.getByRole('button', { name: '永久删除学习记录' }).click()
  await page.getByRole('button', { name: '立即执行' }).click()
  await expect(page.getByText('已删除本空间的学习记录。')).toBeVisible()
  await page.keyboard.press('Escape')
  await openPane(page, '学习主区')
}

test.describe('VeraFolio study workbench', () => {
  test('viewport-fit=cover, theme palette, and single-row desktop top bar', async ({ page }) => {
    await page.goto('/')

    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content')
    expect(viewport).toContain('viewport-fit=cover')
    const hasSafeAreaCss = await page.evaluate(() => {
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          for (const rule of Array.from(sheet.cssRules)) {
            if (rule.cssText.includes('safe-area-inset-top') && rule.cssText.includes('safe-area-inset-bottom')) {
              return true
            }
          }
        } catch {
          // Cross-origin stylesheets can block CSSOM access.
        }
      }
      return false
    })
    expect(hasSafeAreaCss).toBe(true)

    const dark = test.info().project.use.colorScheme === 'dark'
    await expect(page.locator('body')).toHaveCSS('background-color', dark ? 'rgb(38, 38, 36)' : 'rgb(255, 255, 255)')
    const primaryBtn = page.getByRole('button', { name: '下一张' })
    await expect(primaryBtn).toHaveCSS('background-color', dark ? 'rgb(145, 180, 255)' : 'rgb(37, 99, 235)')
    await expect(primaryBtn).toHaveCSS('color', dark ? 'rgb(24, 37, 67)' : 'rgb(255, 255, 255)')

    await expect(page.getByRole('combobox', { name: '切换学习空间' })).toBeVisible()
    await openStudyActions(page)
    await expect(page.getByRole('button', { name: '新建空间' })).toBeVisible()

    const modes = page.getByRole('group', { name: '学习模式' })
    await expect(modes.getByRole('button', { name: '先学后测', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(modes.getByRole('button', { name: '直接测', exact: true })).toHaveAttribute('aria-pressed', 'false')
    await expect(modes.getByRole('button', { name: '逐题练', exact: true })).toHaveAttribute('aria-pressed', 'false')

    const sprintToggle = page.getByRole('button', { name: '10 分钟冲刺' })
    await expect(sprintToggle).toBeVisible()

    const scopeTrigger = page.getByRole('button', { name: /当前范围/ })
    await expect(scopeTrigger).toBeVisible()
    await expect(page.getByRole('list', { name: '学科覆盖范围' })).toHaveCount(0)
    await scopeTrigger.click()
    await expect(page.getByRole('list', { name: '学科覆盖范围' })).toBeVisible()
    await expect(page.getByText('调整学习范围')).toBeVisible()
    await scopeTrigger.click()
    await expect(page.getByRole('list', { name: '学科覆盖范围' })).toHaveCount(0)

    await openPane(page, '资料与目录')
    const outline = page.getByRole('navigation', { name: '本章目录' })
    await expect(outline.getByRole('button', { name: /进出顺序/ })).toContainText('阅读中')

    if (page.viewportSize()!.width === 1440) {
      const topbar = page.locator('.om-topbar')
      const box = (await topbar.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(48)
      expect(box.height).toBeLessThanOrEqual(52)

      const [m1, m2, m3] = await Promise.all(
        ['先学后测', '直接测', '逐题练'].map((name) => modes.getByRole('button', { name, exact: true }).boundingBox()),
      )
      expect(Math.abs(m1!.y - m2!.y)).toBeLessThanOrEqual(1)
      expect(Math.abs(m2!.y - m3!.y)).toBeLessThanOrEqual(1)
    }
  })

  test('left pane holds SourceDocuments above outline; reading width stays <= 752px with inline AI follow-up', async ({
    page,
    request,
  }) => {
    const created = await request.post('/api/spaces', { data: { subject: '经济学', chapter: 'IS-LM' } })
    const { id } = await created.json()
    try {
      await request.post('/api/spaces/' + id + '/documents', {
        data: { name: '宏经讲义', text: 'IS-LM\n政府购买增加使 IS 曲线右移。' },
      })
      await page.goto('/?space=' + id)

      await openPane(page, '资料与目录')
      const leftPane = page.getByRole('complementary', { name: '资料与目录' })
      const materials = leftPane.getByRole('region', { name: '学习资料' })
      const outline = leftPane.getByRole('navigation', { name: '本章目录' })
      await expect(materials).toBeVisible()
      await expect(outline).toBeVisible()

      const matBox = (await materials.boundingBox())!
      const outlineBox = (await outline.boundingBox())!
      expect(matBox.y + matBox.height).toBeLessThanOrEqual(outlineBox.y + 1)
      await expect(materials.getByRole('region', { name: 'AI 辅导' })).toHaveCount(0)

      await openPane(page, '学习主区')
      const article = page.getByRole('article')
      await expect(article.getByRole('region', { name: '学习资料' })).toHaveCount(0)
      const articleBox = (await article.boundingBox())!
      expect(articleBox.width).toBeLessThanOrEqual(752)

      const centerPane = page.getByRole('region', { name: '学习主区' })
      await expect(centerPane.getByRole('region', { name: 'AI 辅导' })).toBeVisible()
    } finally {
      await request.delete('/api/spaces/' + id)
    }
  })

  test('right pane exposes three keyboard-operable tabs; diagram mounts only in Tab 1 and Connection lives in Tab 3', async ({
    page,
  }) => {
    await page.goto('/')
    await openPane(page, '解析与进度')
    const rightPane = page.getByRole('complementary', { name: '解析与进度' })
    const tablist = rightPane.getByRole('tablist', { name: '右栏功能切换' })
    await expect(tablist).toBeVisible()

    const evidenceTab = tablist.getByRole('tab', { name: 'AI 解析与图解' })
    const ledgerTab = tablist.getByRole('tab', { name: '掌握进度' })
    const privacyTab = tablist.getByRole('tab', { name: '记忆与同步' })
    await expect(evidenceTab).toHaveAttribute('aria-selected', 'true')
    await expect(ledgerTab).toHaveAttribute('aria-selected', 'false')
    await expect(privacyTab).toHaveAttribute('aria-selected', 'false')

    const panel = rightPane.getByRole('tabpanel')
    await panel.getByText('循环队列示例').click()
    await expect(panel.getByRole('figure', { name: '循环队列图解' })).toBeVisible()
    await expect(panel).toContainText('VeraFolio 数据结构讲义')

    await evidenceTab.focus()
    await page.keyboard.press('ArrowRight')
    await expect(ledgerTab).toBeFocused()
    await expect(ledgerTab).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('figure')).toHaveCount(0)

    await page.keyboard.press('ArrowRight')
    await expect(privacyTab).toBeFocused()
    await expect(privacyTab).toHaveAttribute('aria-selected', 'true')
    await expect(panel.getByLabel('服务器地址')).not.toBeVisible()
    await panel.getByText('连接设置', { exact: true }).press('Enter')
    await expect(panel.getByLabel('服务器地址')).toBeVisible()
    await expect(panel.getByLabel('VERAFOLIO_ACCESS_TOKEN')).toBeVisible()
    await expect(panel.getByRole('button', { name: '检查并连接' })).toBeVisible()
    await expect(page.getByRole('complementary', { name: '资料与目录' }).getByLabel('服务器地址')).toHaveCount(0)

    await privacyTab.focus()
    await page.keyboard.press('Home')
    await expect(evidenceTab).toBeFocused()
    await expect(evidenceTab).toHaveAttribute('aria-selected', 'true')
    await expect(panel.getByRole('figure', { name: '循环队列图解' })).toBeVisible()
  })

  test('desktop keeps BatchAnswerSheet mounted across right-pane tab switches and Ctrl+J collapse, guards shortcuts, and preserves Left->Center->Right DOM order off-quiz', async ({
    page,
  }) => {
    test.skip(page.viewportSize()!.width < 1100, 'Desktop three-pane quiz docking and shortcuts apply >= 1100px')
    await page.goto('/')
    await expect(page.getByRole('article')).toBeVisible()

    const domOrder = await page.evaluate(() => {
      const left = document.querySelector('.om-pane-left')!
      const center = document.querySelector('.om-pane-center')!
      const right = document.querySelector('.om-pane-right')!
      return {
        leftBeforeCenter: Boolean(left.compareDocumentPosition(center) & Node.DOCUMENT_POSITION_FOLLOWING),
        centerBeforeRight: Boolean(center.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING),
      }
    })
    expect(domOrder).toEqual({ leftBeforeCenter: true, centerBeforeRight: true })

    const leftToggle = page.getByRole('button', { name: '折叠左栏' })
    const rightToggle = page.getByRole('button', { name: '折叠右栏' })
    await expect(leftToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(rightToggle).toHaveAttribute('aria-expanded', 'true')

    await page.keyboard.press('Control+Shift+J')
    await expect(rightToggle).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('complementary', { name: '解析与进度' })).toBeVisible()
    await page.keyboard.press('Control+Alt+b')
    await expect(leftToggle).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Control+b')
    await expect(leftToggle).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Control+b')
    await expect(leftToggle).toHaveAttribute('aria-expanded', 'true')

    await chooseStudyMode(page, '直接测')
    const sheet = page.getByLabel('批量作答')
    const sheetNav = page.getByRole('navigation', { name: '测验题号' })
    const submit = page.getByRole('button', { name: '确认交卷' })
    await expect(sheet).toBeVisible()

    await page.route('**/draft', (route) => route.fulfill({ status: 503 }))
    await sheet.fill('A,B,C,D,A')
    await expect(sheetNav.getByRole('status')).toContainText('尚未保存')
    await expect(sheetNav.getByRole('button', { name: '重试保存' })).toBeVisible()

    await sheet.focus()
    await page.keyboard.press('Control+j')
    await expect(rightToggle).toHaveAttribute('aria-expanded', 'true')

    await page.getByRole('tablist', { name: '右栏功能切换' }).getByRole('tab', { name: '记忆与同步' }).click()
    await page.getByText('连接设置', { exact: true }).click()
    await expect(page.getByLabel('服务器地址')).toBeVisible()
    await expect(sheet).toBeVisible()
    await expect(sheet).toHaveValue('A,B,C,D,A')
    await expect(sheetNav.getByRole('status')).toContainText('尚未保存')
    await expect(sheetNav.getByRole('button', { name: '重试保存' })).toBeVisible()
    await expect(submit).toBeVisible()

    await page.getByRole('heading', { name: '章节测验' }).click()
    await page.keyboard.press('Control+j')
    await expect(rightToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('complementary', { name: '解析与进度' })).toBeHidden()
    await expect(sheet).toBeVisible()
    await expect(sheet).toHaveValue('A,B,C,D,A')
    await expect(sheetNav.getByRole('button', { name: '重试保存' })).toBeVisible()
    await expect(submit).toBeVisible()

    await page.keyboard.press('Control+j')
    await expect(rightToggle).toHaveAttribute('aria-expanded', 'true')
    const articleBox = (await page.getByRole('article').boundingBox())!
    const sheetBox = (await sheetNav.boundingBox())!
    expect(articleBox.x + articleBox.width).toBeLessThan(sheetBox.x)

    await page.unroute('**/draft')
    await sheetNav.getByRole('button', { name: '重试保存' }).click()
    await expect(sheetNav.getByRole('status')).toHaveText('已保存')
    await submit.click()
    await expect(page.getByRole('region', { name: '交卷摘要' })).toBeFocused()
    await restoreWalkthrough(page)
  })

  test('Ctrl+Enter in the desktop answer sheet respects validation and explicit blank confirmation', async ({ page }) => {
    test.skip(page.viewportSize()!.width < 1100, 'Desktop keyboard shortcut')
    await page.goto('/')
    await chooseStudyMode(page, '直接测')
    const sheet = page.getByLabel('批量作答')
    const submit = page.getByRole('button', { name: '确认交卷' })
    for (const draft of ['A,E,?,跳,D', 'A,,?,跳,D']) {
      await sheet.fill(draft)
      await expect(submit).toBeDisabled()
      await sheet.press('Control+Enter')
      await expect(sheet).toHaveValue(draft)
      await expect(page.getByRole('region', { name: '交卷摘要' })).toHaveCount(0)
    }
    await page.getByLabel('确认留空').check()
    await expect(submit).toBeEnabled()
    await sheet.press('Control+Enter')
    const summary = page.getByRole('region', { name: '交卷摘要' })
    await expect(summary).toBeFocused()
    await expect(summary).toContainText('未答 1')
    await restoreWalkthrough(page)
  })

  test('desktop offline alert renders visibly above the three panes and Tab 3 reports error badge when offline', async ({
    page,
  }) => {
    test.skip(page.viewportSize()!.width < 1100, 'Desktop three-pane alert placement applies >= 1100px')
    await page.goto('/')
    await chooseStudyMode(page, '直接测')
    const sheet = page.getByLabel('批量作答')
    await sheet.fill('A,B,C')
    await expect(page.getByRole('navigation', { name: '测验题号' }).getByRole('status')).toHaveText('已保存')

    await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
    await page.reload()

    const alert = page.getByRole('alert').filter({ hasText: '离线' })
    await expect(alert).toBeVisible()
    const [alertBox, centerBox, rightBox] = await Promise.all([
      alert.boundingBox(),
      page.getByRole('region', { name: '学习主区' }).boundingBox(),
      page.getByRole('complementary', { name: '解析与进度' }).boundingBox(),
    ])
    expect(alertBox!.y).toBeGreaterThanOrEqual(0)
    expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
    expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(centerBox!.y + 1)
    expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(rightBox!.y + 1)

    await page.getByRole('tablist', { name: '右栏功能切换' }).getByRole('tab', { name: '记忆与同步' }).click()
    const connectionPanel = page.getByRole('region', { name: '后端连接与同步' })
    await expect(connectionPanel).toContainText('连接异常')
    await expect(connectionPanel).not.toContainText('已连接本站')

    await page.unroute('**/api/**')
    await page.reload()
    await page.getByLabel('确认留空').check()
    await page.getByRole('button', { name: '确认交卷' }).click()
    await expect(page.getByRole('region', { name: '交卷摘要' })).toBeFocused()
    await restoreWalkthrough(page)
  })

  test('right-pane tabs, exclusive top drawers and active sprint controls keep keyboard focus', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('article')).toBeVisible()

    const ariaCheck = await page.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll('[aria-label="右栏功能切换"] [role="tab"]'))
      const controls = tabs.map((tab) => {
        const id = tab.getAttribute('aria-controls')
        const panel = id ? document.getElementById(id) : null
        return {
          id,
          exists: !!panel,
          role: panel?.getAttribute('role'),
          tabIndex: panel?.getAttribute('tabindex'),
        }
      })
      const nestedAside = document.querySelectorAll('aside aside').length
      const rolelessDivLabel = document.querySelectorAll('div[aria-label]:not([role])').length
      return { controls, nestedAside, rolelessDivLabel }
    })
    expect(ariaCheck.controls).toEqual([
      { id: 'om-rpanel-evidence', exists: true, role: 'tabpanel', tabIndex: '0' },
      { id: 'om-rpanel-ledger', exists: true, role: 'tabpanel', tabIndex: '0' },
      { id: 'om-rpanel-privacy', exists: true, role: 'tabpanel', tabIndex: '0' },
    ])
    expect(ariaCheck.nestedAside).toBe(0)
    expect(ariaCheck.rolelessDivLabel).toBe(0)

    await openStudyActions(page)
    await page.getByRole('button', { name: /当前范围/ }).click()
    await expect(page.getByRole('list', { name: '学科覆盖范围' })).toBeVisible()
    await page.getByRole('button', { name: '新建空间' }).click()
    await expect(page.getByRole('region', { name: '新建学习空间' })).toBeVisible()
    await expect(page.getByRole('list', { name: '学科覆盖范围' })).toHaveCount(0)
    await page.getByRole('button', { name: '10 分钟冲刺', exact: true }).click()
    await expect(page.getByRole('button', { name: '还剩 10 分钟' })).toBeVisible()
    await expect(page.getByRole('region', { name: '新建学习空间' })).toHaveCount(0)

    await page.getByRole('button', { name: '还剩 10 分钟' }).click()
    await page.getByRole('button', { name: '开始冲刺' }).click()
    const sprintStatus = page.getByRole('region', { name: '冲刺状态' })
    await expect(sprintStatus).toBeVisible()
    const activeSprintBtn = page.getByRole('button', { name: /冲刺中/ })
    await activeSprintBtn.click()
    await expect(sprintStatus).toBeFocused()
    await page.getByRole('button', { name: '查看答案' }).click()
    await expect(page.getByRole('region', { name: '变式练习' })).toContainText('已查看解析')
    await page.getByRole('button', { name: '退出冲刺' }).click()
    await restoreWalkthrough(page)

    await page.getByRole('button', { name: '下一张' }).click()
    await openPane(page, '解析与进度')
    const rightPane = page.getByRole('complementary', { name: '解析与进度' })
    await expect(rightPane).not.toContainText(/按需图示挂载状态|仅文本证据|未声明交互图示/)
    await openPane(page, '学习主区')
    await page.getByRole('button', { name: '上一张' }).click()

    await chooseStudyMode(page, '直接测')
    await page.getByLabel('批量作答').fill('A,B?,跳,跳,D')
    await page.getByRole('button', { name: '确认交卷' }).click()
    const summary = page.getByRole('region', { name: '交卷摘要' })
    await expect(summary).toBeFocused()

    const masteryTable = summary.getByRole('table', { name: '考点掌握状态' })
    await summary.getByText('考点掌握状态', { exact: true }).press('Enter')
    await expect(masteryTable).toBeVisible()
    await expect(masteryTable).toContainText(/栈的先进后出.*独立正确 1 次/)
    await expect(masteryTable).toContainText(/共享栈.*未验证/)
    await expect(masteryTable).toContainText(/循环队列长度.*待补/)

    await openPane(page, '资料与目录')
    const leftPane = page.getByRole('complementary', { name: '资料与目录' })
    await expect(leftPane).toContainText(/栈的先进后出.*独立正确 1 次/)
    await expect(leftPane).toContainText(/循环队列长度.*待补/)

    await openPane(page, '解析与进度')
    const tablist = rightPane.getByRole('tablist', { name: '右栏功能切换' })
    const evidenceTab = tablist.getByRole('tab', { name: 'AI 解析与图解' })
    const ledgerTab = tablist.getByRole('tab', { name: '掌握进度' })
    const privacyTab = tablist.getByRole('tab', { name: '记忆与同步' })
    await evidenceTab.click()
    await evidenceTab.focus()
    await page.keyboard.press('ArrowRight')
    await expect(ledgerTab).toBeFocused()
    await expect(ledgerTab).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowRight')
    await expect(privacyTab).toBeFocused()
    await expect(privacyTab).toHaveAttribute('aria-selected', 'true')

    await restoreWalkthrough(page)
  })

  test('the ledger announces unresolved convention conflicts before the quiz', async ({ page, request }) => {
    const created = await request.post('/api/spaces', { data: { subject: '数据结构冲突', chapter: '队列' } })
    const { id } = await created.json()
    try {
      await request.post('/api/spaces/' + id + '/documents', { data: { name: '书一', text: 'rear 指向队尾元素。' } })
      await request.post('/api/spaces/' + id + '/documents', { data: { name: '书二', text: 'rear 指向下一个空位。' } })
      await page.goto('/?space=' + id)
      await openPane(page, '解析与进度')
      await page.getByRole('tablist', { name: '右栏功能切换' }).getByRole('tab', { name: '掌握进度' }).click()
      const ledger = page.getByRole('tabpanel', { name: '掌握进度' })
      await expect(ledger.getByRole('alert')).toContainText('教材约定冲突')
      await expect(ledger.getByRole('alert')).toContainText('相关考点暂停计分')
      await expect(ledger.getByRole('alert')).toHaveCSS('border-radius', '12px')
      await openPane(page, '学习主区')
      await expect(page.getByRole('region', { name: '教材约定冲突' })).toHaveCSS('border-radius', '12px')
      await openPane(page, '资料与目录')
      await expect(page.locator('.source').first()).toHaveCSS('border-radius', '12px')
      expect(await page.evaluate(() => document.querySelectorAll('aside aside').length)).toBe(0)
    } finally {
      await request.delete('/api/spaces/' + id)
    }
  })

  test('360x800 mobile renders in-flow 3-segment switcher and >= 44px touch targets across panes', async ({
    page,
  }) => {
    test.skip(page.viewportSize()!.width >= 1100, 'Mobile 3-segment switcher applies under 1100px')
    await page.goto('/')

    const banner = page.getByRole('banner')
    const switcher = page.getByRole('group', { name: '工作区切换' })
    await expect(switcher).toBeVisible()

    const bannerBox = (await banner.boundingBox())!
    const switcherBox = (await switcher.boundingBox())!
    expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(switcherBox.y + 1)

    for (const label of ['资料与目录', '学习主区', '解析与进度'] as const) {
      const btn = switcher.getByRole('button', { name: label })
      await btn.click()
      await expect(btn).toHaveAttribute('aria-pressed', 'true')
      const undersized = await page
        .locator('button:visible, select:visible, input:visible, summary:visible, a:visible')
        .evaluateAll((els) =>
          els
            .filter((el) => {
              if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return false
              return el.getBoundingClientRect().height < 44
            })
            .map((el) => `${el.tagName}:${el.textContent?.trim()}:${el.getBoundingClientRect().height.toFixed(1)}`),
        )
      expect(undersized).toEqual([])
    }

    await page.getByRole('tablist', { name: '右栏功能切换' }).getByRole('tab', { name: '掌握进度' }).click()
    await page.getByRole('button', { name: '直接开始本章测验' }).click()
    await expect(switcher.getByRole('button', { name: '学习主区' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('heading', { name: '章节测验' })).toBeVisible()

    await expect(page.getByRole('link', { name: '回到答题卡' })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: '确认留空' })).toBeVisible()
    const quizTargets = await page
      .locator('a:visible, label:has(input[type="checkbox"]):visible')
      .evaluateAll((els) =>
        els
          .filter((el) => el.getBoundingClientRect().height < 44)
          .map((el) => `${el.tagName}:${el.textContent?.trim()}:${el.getBoundingClientRect().height.toFixed(1)}`),
      )
    expect(quizTargets).toEqual([])

    await page.getByLabel('批量作答').fill('A,跳,跳,跳,D')
    await page.getByRole('button', { name: '确认交卷' }).click()
    const summary = page.getByRole('region', { name: '交卷摘要' })
    const jumpLink = summary.getByRole('link', { name: /第 5 题.*循环队列长度/ })
    await expect(jumpLink).toBeVisible()
    expect((await jumpLink.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await jumpLink.click()
    await expect(switcher.getByRole('button', { name: '学习主区' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#queue-length')).toBeInViewport()
    await openPane(page, '解析与进度')
    await jumpLink.press('Enter')
    const target = page.locator('#queue-length')
    await expect(target).toBeFocused()
    await expect(target.getByRole('heading')).toBeInViewport()
    await page.keyboard.press('Tab')
    await expect(target.getByRole('button', { name: '提出异议' })).toBeFocused()

    await restoreWalkthrough(page)
    await openStudyActions(page)
    await page.getByRole('button', { name: '10 分钟冲刺', exact: true }).click()
    await page.getByRole('button', { name: '还剩 10 分钟' }).click()
    await page.getByText('调整顺序和用时').click()
    await expect(page.getByRole('region', { name: '冲刺预览' }).getByRole('checkbox').first()).toBeVisible()
    const sprintCheckboxes = await page
      .locator('.sprint label:has(input[type="checkbox"]):visible')
      .evaluateAll((els) =>
        els
          .filter((el) => el.getBoundingClientRect().height < 44)
          .map((el) => `${el.textContent?.trim()}:${el.getBoundingClientRect().height.toFixed(1)}`),
      )
    expect(sprintCheckboxes).toEqual([])

    await page.goto('/?space=99999999-9999-4999-8999-999999999999')
    const backHome = page.getByRole('link', { name: '返回学习空间' })
    await expect(backHome).toBeVisible()
    expect((await backHome.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  })

  test('Tailwind utility cascade wins over base element styles and single-button Tutor stays compact', async ({
    page,
    request,
  }) => {
    test.skip(page.viewportSize()!.width < 1100, 'Desktop width check for single-button Tutor and Tailwind cascade')
    await page.goto('/')
    await chooseStudyMode(page, '逐题练')
    const practiceBtn = page.getByRole('button', { name: /^练习 · / }).first()
    await expect(practiceBtn).toBeVisible()
    await expect(practiceBtn).toHaveCSS('flex-direction', 'column')
    await expect(practiceBtn).not.toHaveCSS('align-items', 'center')
    const [btnBox0, labelBox] = await Promise.all([
      practiceBtn.boundingBox(),
      practiceBtn.locator('span').first().boundingBox(),
    ])
    expect(labelBox!.x - btnBox0!.x).toBeLessThanOrEqual(20)
    await page.getByRole('button', { name: '查看答案' }).click()
    await expect(page.getByRole('region', { name: '变式练习' })).toContainText('已查看解析')
    await restoreWalkthrough(page)

    const created = await request.post('/api/spaces', { data: { subject: '级联验证', chapter: '样章' } })
    const { id } = await created.json()
    try {
      await request.post('/api/spaces/' + id + '/documents', {
        data: { name: '笔记', text: '样章\n单按钮追问不应拉宽。' },
      })
      await page.goto('/?space=' + id)
      const article = page.getByRole('article')
      const genBtn = article.getByRole('button', { name: '生成本页变式' })
      await expect(genBtn).toBeVisible()
      const [articleBox, btnBox] = await Promise.all([article.boundingBox(), genBtn.boundingBox()])
      expect(btnBox!.width).toBeLessThan(articleBox!.width * 0.6)
    } finally {
      await request.delete('/api/spaces/' + id)
    }
  })

  for (const vp of HANDOFF_VIEWPORTS) {
    test(`zero horizontal overflow across handoff viewport ${vp.name} (${vp.width}x${vp.height})`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop', 'Run the 9-viewport matrix once per suite pass')
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/')
      await expect(page.getByRole('heading', { name: '栈与队列的输出顺序' })).toBeVisible()

      const overflow = await page.evaluate(() => {
        const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth
        const main = document.querySelector('main')
        const mainOverflow = main ? main.scrollWidth - main.clientWidth : 0
        const clippedControls = Array.from(document.querySelectorAll('button, select, input, a'))
          .filter((el) => {
            const rect = el.getBoundingClientRect()
            return rect.width > 0 && rect.height > 0 && rect.right > window.innerWidth + 0.5
          })
          .map((el) => `${el.tagName}:${el.textContent?.trim()}:${Math.round(el.getBoundingClientRect().right)}>${window.innerWidth}`)
        return { docOverflow, mainOverflow, clippedControls }
      })

      expect(overflow.docOverflow).toBeLessThanOrEqual(0)
      expect(overflow.mainOverflow).toBeLessThanOrEqual(0)
      expect(overflow.clippedControls).toEqual([])

      const outDir = path.resolve(import.meta.dirname, '..', 'test-results', 'redesign-matrix')
      mkdirSync(outDir, { recursive: true })
      await page.screenshot({ path: path.join(outDir, `${vp.name}-${vp.width}x${vp.height}.png`) })
    })
  }
})
