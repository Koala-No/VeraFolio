import { expect, test, type Page } from '@playwright/test'
import manifest from '../package.json' with { type: 'json' }
import { pick, openSettings } from './nav'

async function productionUpdates(page: Page, platform: string) {
  // Exercise the production schedule without enabling automatic checks in development.
  await page.route('**/src/Updates.tsx*', async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace('import.meta.env.PROD', 'true')
      .replace('import.meta.env.TAURI_ENV_PLATFORM', JSON.stringify(platform))
    await route.fulfill({ response, body })
  })
}

test('iOS directs learners to App Store or TestFlight without checking GitHub', async ({ page }) => {
  await productionUpdates(page, 'ios')
  let checks = 0
  await page.route('https://api.github.com/**', route => { checks++; return route.abort() })
  await page.goto('/')
  await openSettings(page)
  await page.getByRole('button', { name: '关于', exact:true }).click()
  await expect(page.getByText('请在 App Store 或 TestFlight 中更新知隅。')).toBeVisible()
  await expect(page.getByRole('button', { name: '检查更新' })).toHaveCount(0)
  expect(checks).toBe(0)
})

test('macOS explains how to replace the app after the disk image opens', async ({ page }) => {
  await productionUpdates(page, 'darwin')
  await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }))
  await page.goto('/')
  await expect(page.getByLabel('向 AI 追问')).toBeVisible()
  await page.evaluate(() => {
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      transformCallback: () => 8,
      async invoke(command: string) {
        if (command === 'check_update') return '9.1.2'
        if (command !== 'install_update') throw new Error('Unexpected command ' + command)
      },
    } })
    Reflect.deleteProperty(navigator, 'onLine')
    window.dispatchEvent(new Event('online'))
  })
  const notice = page.getByRole('region', { name: '应用更新' })
  await notice.getByRole('button', { name: '下载并安装' }).click()
  await expect(notice).toContainText('将磁盘映像中的 VeraFolio 拖入“应用程序”并确认替换')
})

test('reconnecting offers an update without disturbing a draft, and About can install a skipped release', async ({ page }, info) => {
  await productionUpdates(page, 'windows')
  await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }))
  await page.goto('/')
  const draft = page.getByLabel('向 AI 追问')
  await draft.fill('栈顶可以是空的吗？')
  const notice = page.getByRole('region', { name: '应用更新' })
  await expect(notice).toHaveCount(0)

  await page.evaluate(() => {
    const calls: unknown[] = []
    let first = true
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      transformCallback: () => 8,
      async invoke(command: string, args: { onProgress: { onmessage: (value: number) => void } }) {
        calls.push([command, args])
        sessionStorage.setItem('calls', JSON.stringify(calls))
        if (command === 'check_update') return '9.1.2'
        if (command !== 'install_update') throw new Error('Unexpected command')
        args.onProgress.onmessage(43)
        if (first) {
          first = false
          await new Promise(resolve => window.addEventListener('finishDownload', resolve, { once: true }))
          throw 'verify'
        }
        args.onProgress.onmessage(100)
      },
    } })
    Reflect.deleteProperty(navigator, 'onLine')
    window.dispatchEvent(new Event('online'))
  })
  const calls = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('calls')!))
  await expect(notice).toContainText('新版本 9.1.2')
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue('栈顶可以是空的吗？')
  await expect(notice.getByRole('button', { name: '下载并安装' })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('update-in-study.png') })
  await notice.getByRole('button', { name: '跳过此版本' }).click()
  await expect(notice).toHaveCount(0)
  expect(await calls()).toEqual([['check_update', {}]])

  await openSettings(page)
  await pick(page.getByLabel('界面语言'), 'en-US')
  const search = page.getByRole('searchbox', { name: 'Search settings' })
  await search.fill('Check for updates')
  await search.press('Enter')
  const check = page.getByRole('button', { name: 'Check for updates' })
  await expect(check).toBeFocused()
  await check.press('Enter')
  const install = page.getByRole('button', { name: 'Download and install' })
  await install.click()
  await expect(install).toBeDisabled()
  await expect(page.getByText('Downloading 43%')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('finishDownload')))
  await expect(page.getByText(/Verification failed/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('update-verify.png') })
  await install.click()
  await expect(page.getByText(/Confirm installation when prompted/)).toBeVisible()
  const request = ['install_update', { version: '9.1.2', onProgress: '__CHANNEL__:8' }]
  expect(await calls()).toEqual([['check_update', {}], ['check_update', {}], request, request])
})

test('a manual web check bypasses the recent result and downloads the official build only on request', async ({ page, context }) => {
  await productionUpdates(page, 'web')
  const [major, minor, patch] = manifest.version.split('.').map(Number)
  const next = [major, minor, patch + 1].join('.')
  let published = manifest.version
  let checks = 0
  const downloads: string[] = []
  await page.route('https://api.github.com/**', route => {
    checks++
    const release = {
      tag_name: 'v' + published, draft: false, prerelease: false,
      assets: [{ name: `VeraFolio_${published}_web.zip`, state: 'uploaded' }],
    }
    return route.fulfill({ json: [release, { ...release, tag_name: 'v9.0.0', prerelease: true }] })
  })
  await page.route('**/version.json', route => route.fulfill({ json: { version: manifest.version } }))
  await context.route('https://github.com/**', route => {
    downloads.push(route.request().url())
    return route.fulfill({ contentType: 'application/zip', headers: { 'Content-Disposition': 'attachment' }, body: 'ZIP' })
  })
  await page.goto('/')
  await openSettings(page)
  await page.getByRole('button', { name: '关于', exact: true }).click()
  await expect(page.getByText('已是最新版本。')).toBeVisible()
  published = next
  await page.reload()
  await openSettings(page)
  await page.getByRole('button', { name: '关于', exact: true }).click()
  await expect(page.getByText('已是最新版本。')).toBeVisible()
  expect(checks).toBe(1)
  await page.getByRole('button', { name: '检查更新' }).click()
  const update = page.getByRole('button', { name: '更新网页版' })
  await expect(update).toBeEnabled()
  expect(downloads).toEqual([])
  await update.click()
  await expect.poll(() => downloads).toEqual([
    `https://github.com/Koala-No/VeraFolio/releases/download/v${next}/VeraFolio_${next}_web.zip`,
  ])
  await expect(page.getByRole('region', { name: '应用更新' })).toContainText('已开始下载网页版部署包')
})

test('About shows a failed background check and allows a retry after opening settings', async ({ page }) => {
  await productionUpdates(page, 'web')
  let attempts = 0
  await page.route('https://api.github.com/**', route => ++attempts === 1
    ? route.fulfill({ status: 503 }) : route.fulfill({ json: [] }))
  const background = page.waitForResponse(response => response.url().startsWith('https://api.github.com/'))
  await page.goto('/')
  await background
  await openSettings(page)
  await page.getByRole('button', { name: '关于', exact: true }).click()
  await expect(page.getByText(/无法连接 GitHub/)).toBeVisible()
  await page.getByRole('button', { name: '检查更新' }).click()
  await expect(page.getByText('已是最新版本。')).toBeVisible()
  expect(attempts).toBe(2)
})
