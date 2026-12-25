import { openPane } from './nav'
import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test('Linux bank picker reads nested cards and keeps the current response on cancel', async ({page}) => {
  await page.goto('/')
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  const input = page.getByRole('textbox', {name:'输入问题'})
  await input.fill('我要学习 11408')
  await input.press('Enter')
  await button('稍后').click()
  await button('创建并进入').click()
  await openPane(page, '学习主区')
  const panel = page.getByRole('region', {name:'学科练习'})
  await expect(panel.getByText('打开本机题库')).toBeVisible()
  await page.evaluate(card => {
    Object.defineProperty(navigator, 'userAgent', {value:'Linux x86_64'})
    let first = true
    Object.assign(window,{isTauri:true,__TAURI_INTERNALS__:{
      async invoke(command:string, args:{path:string;options:{directory:boolean;recursive:boolean}}) {
        if (command === 'plugin:dialog|open' && args.options.directory && args.options.recursive) {
          if (!first) return null
          first = false
          return '/bank'
        }
        if (command === 'plugin:fs|read_dir' && args.path === '/bank/')
          return [{name:'DS',isDirectory:true},{name:'link',isDirectory:true,isSymlink:true}]
        if (command === 'plugin:fs|read_dir' && args.path === '/bank/DS/') return [{name:'q001.md',isFile:true}]
        if (command === 'plugin:fs|stat') return {size:card.length}
        if (command === 'plugin:fs|read_file' && args.path === '/bank/DS/q001.md') return new TextEncoder().encode(card)
        throw new Error(command)
      }
    }})
  },await readFile('tests/banks/11408/q001.md','utf8'))
  await panel.getByText('打开本机题库').click()
  await expect(panel).toContainText('容量为 5')
  const answer = panel.getByRole('radio').nth(1)
  await answer.check()
  await panel.getByText('更换本机题库').click()
  await expect(panel.getByLabel(/选择题库文件夹/)).toBeEnabled()
  await expect(answer).toBeChecked()
})
