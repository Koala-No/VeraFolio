import { expect, test } from '@playwright/test'
import { openRightTab, openSettings } from './nav'

test('send an explicit C++ program to the connected verifier and step over stdin', async ({ page, request }) => {
  const created = await request.post('/api/spaces', { data: { subject: '算法', chapter: '数组' } })
  const { id } = await created.json()
  try {
    await page.goto('/?space=' + id)
    await openSettings(page)
    await page.getByRole('button', { name: '就绪度' }).click()
    await expect(page.getByRole('list', { name: '能力就绪矩阵' })).toContainText('C/C++ 编译就绪', {timeout:15000})
    await page.keyboard.press('Escape')
    await openRightTab(page, 'AI 解析与图解')
    await page.getByText('代码执行轨迹图', { exact: true }).click()
    const sent: object[] = []
    page.on('request', request => { if (request.url().endsWith('/trace')) sent.push(request.postDataJSON()) })
    await page.getByLabel('执行环境').selectOption('cpp')
    const source = '#include <stdio.h>\nint main(){\n int i=0;\n scanf("%d",&i);\n i+=2;\n return 0;\n}'
    await page.getByLabel('源代码').fill(source)
    await page.getByLabel('整数输入').fill('42')
    await page.getByRole('button', { name: '发送到服务器运行' }).click()
    await page.getByLabel('整数输入').fill('19')
    await expect(page.getByRole('button', { name: '确认发送并运行' })).toHaveCount(0)
    await page.getByRole('button', { name: '发送到服务器运行' }).click()
    expect(sent).toEqual([])
    await page.getByRole('button', { name: '确认发送并运行' }).click()
    const frame = page.getByRole('region', { name: '执行快照' })
    await frame.getByRole('button', { name: '最后一步' }).click()
    await expect(frame).toContainText('i = 21')
    expect(sent).toEqual([{ language: 'cpp', source, inputs: [19] }])
  } finally {
    await request.delete('/api/spaces/' + id)
  }
})
