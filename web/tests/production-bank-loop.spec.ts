import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chooseStudyMode, openPane } from './nav'

test('Offline 11408 onboarding opens a nested folder and creates a closed paper', async ({ page }, info) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const folder = info.outputPath('408')
  for (const topic of ['栈', '队列']) {
    const path = join(folder, '数据结构', topic)
    await mkdir(path, { recursive: true })
    const question = ['---', 'doc_type: 题目', '科目: 408', '模块: 选择', '---', '# ' + topic,
      topic + '的出入顺序是什么？', '## 选项', 'A. 后进先出', 'B. 先进先出', 'C. 随机', 'D. 都不对',
      '## 参考答案', topic === '栈' ? 'A' : 'B', '## 解析', '交卷后查阅'].join('\n')
    await writeFile(join(path, 'q001.md'), question)
  }
  await page.addInitScript(() => localStorage.setItem('verafolio.theme', 'glass'))
  await page.goto('/')
  const input = page.getByRole('textbox', {name:'输入问题'})
  await input.fill('我要学习 11408')
  await input.press('Enter')
  await button('稍后').click()
  await expect(page.getByLabel('学科名称')).toHaveValue('11408 考研')
  await button('创建并进入').click()
  await openPane(page, '学习主区')
  const panel = page.getByRole('region', {name:'学科练习'})
  await panel.getByLabel(/选择题库文件夹/).setInputFiles(folder)
  await expect(panel).toContainText('可练 2 题')
  await expect(panel.getByRole('radio')).toHaveCount(4)
  await expect(panel.getByRole('radio').first()).toBeInViewport()
  await page.screenshot({path:info.outputPath('bank.png')})
  await chooseStudyMode(page, '直接测')
  await expect(page.locator('article legend')).toHaveCount(2)
  await expect(page.getByText('交卷后查阅')).toHaveCount(0)
  await page.getByRole('radio').first().check()
  await page.getByRole('link', {name:'返回首页'}).click()
  await page.getByRole('button', {name:/11408.*继续上次测验/}).click()
  await expect(page.getByRole('radio').first()).toBeChecked()
  await page.reload()
  await expect(page.getByRole('radio').first()).toBeChecked()
  await expect(page.locator('select')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('closed.png')})
  for (const restart of ['重新作答原卷', '按最新题库出卷']) {
    await page.getByRole('radio').first().check()
    await page.getByRole('radio').nth(5).check()
    await button('确认交卷').click()
    await expect(page.getByRole('region', {name:'交卷摘要'})).toBeVisible()
    await expect(page.getByText('交卷后查阅', {exact:true}).first()).toBeAttached()
    await button(restart).click()
    await expect(page.locator('article legend')).toHaveCount(2)
    await expect(page.getByRole('radio').first()).not.toBeChecked()
  }
})
