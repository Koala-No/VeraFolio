import { expect, test } from '@playwright/test'
import { pick, openRightTab } from './nav'

test('A desktop learner can choose local Python, cancel a replacement and disconnect it offline', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('banner')).toContainText('408')
  await openRightTab(page, 'AI 解析与图解')
  await page.context().setOffline(true)
  await page.evaluate(() => {
    let selected: [string, string] | null = null
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      async invoke(command: string, args: {action: string, source: string, inputs: number[]}) {
        if (command === 'python_environment') {
          if (args.action === 'detect') throw 'missing'
          if (args.action === 'file') throw 'cancelled'
          if (args.action === 'folder') selected = selected
            ? ['C:\\Python313\\python.exe', '3.13.2']
            : ['C:\\Python312\\python.exe', '3.12.10']
          if (args.action === 'clear') selected = null
          return selected
        }
        if (command === 'python_trace' && args.source === 'print(input[0])' && args.inputs[0] === 7) {
          return { frames: [{ step: 1, line: 1, event: 'io', stdout: '7\n',
            stack_vars: {}, array_slots: { input: ['7'] }, heap_nodes: {}, pointer_edges: {} }] }
        }
        throw new Error('Unexpected command ' + command)
      },
    } })
  })
  await page.getByText('代码执行轨迹图', { exact: true }).click()
  await pick(page.getByRole('combobox', { name: '执行环境' }), 'cpython')
  const env = page.getByRole('group', { name: '本机解释器' })
  const run = page.getByRole('button', { name: '运行代码' })
  const output = page.locator('.om-stdout')
  await page.getByLabel('源代码', { exact: true }).fill('print(input[0])')
  await page.getByLabel('整数输入').fill('7')
  await expect(run).toBeDisabled()
  await env.getByRole('button', { name: '自动检测' }).click()
  await expect(env.getByRole('alert')).toContainText('未找到解释器')
  await env.getByRole('button', { name: '选择目录' }).click()
  await expect(env).toContainText('CPython 3.12.10')
  await run.click()
  await expect(output).toContainText('7')
  await env.getByRole('button', { name: '选择解释器' }).click()
  await expect(env.getByRole('alert')).toHaveCount(0)
  await expect(env).toContainText('C:\\Python312\\python.exe')
  await expect(output).toContainText('7')
  await env.getByRole('button', { name: '选择目录' }).click()
  await expect(env).toContainText('CPython 3.13.2')
  await expect(output).toHaveCount(0)
  await run.click()
  await expect(output).toContainText('7')
  await env.getByRole('button', { name: '取消关联' }).click()
  await expect(env).not.toContainText('python.exe')
  await expect(output).toHaveCount(0)
  await expect(run).toBeDisabled()
  await expect(page.getByLabel('源代码', { exact: true })).toHaveValue('print(input[0])')
})
