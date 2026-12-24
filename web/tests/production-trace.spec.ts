import { expect, test } from '@playwright/test'
import { openRightTab } from './nav'

test('bundled MicroPython works offline and cannot reach files, JavaScript or unbounded resources', async ({ page, context }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await context.setOffline(true)
  await page.reload()
  await button('新建空间').click()
  await page.getByLabel('学科名称').fill('计算机')
  await page.getByLabel('当前章节').fill('算法')
  await button('创建并进入').click()
  await openRightTab(page, 'AI 解析与图解')
  await page.getByText('代码执行轨迹图', { exact: true }).click()
  await page.getByLabel('执行环境').selectOption('micropython')
  await page.getByLabel('整数输入').fill('3')
  const run = async (source: string) => {
    await page.getByLabel('源代码', { exact: true }).fill(source)
    await button('运行代码').click()
  }
  await run('import math\ndef total(n):\n    return sum(range(n))\nprint("结果", total(int(input())), math.sqrt(9))')
  await expect(page.getByLabel('标准输出')).toHaveText('结果 3 3.0')
  for (const [source, error] of [
    ['from js import fetch', '无法访问'],
    ['open("example")', '无法访问'],
    ['x = bytearray(4000000)', 'MemoryError'],
    ['print("a" * 20000)', '输出超过'],
    ['while True: pass', '超时'],
  ]) {
    await run(source)
    await expect(page.getByRole('alert')).toContainText(error)
  }
  await run('print(1 + 2)')
  await expect(page.getByLabel('标准输出')).toHaveText('3')
})
