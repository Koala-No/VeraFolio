import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const memory = process.argv.includes('--memory')
const transformed = new Set()
const server = await createServer({
  root, logLevel: 'error', cacheDir: 'node_modules/.vite-draft-benchmark',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  plugins: [{
    name: 'benchmark-draft-projection', enforce: 'pre',
    transform(source, id) {
      // Recreate daee97f's full load and general commit without changing unrelated code.
      const replacements = {
        'localVault.ts': ["resource === 'draft' ? 'draft' :", "resource === 'draft' ? globalThis.draftProjection :"],
        'syncVault.ts': ["else if (local && batch.events.length === 1", "else if (globalThis.draftProjection === 'draft' && local && batch.events.length === 1"],
      }
      for (const [file, [target, replacement]] of Object.entries(replacements)) {
        if (!id.endsWith('/src/' + file)) continue
        assert.equal(source.split(target).length, 2, 'Update the draft benchmark for ' + file)
        transformed.add(file)
        return source.replace(target, replacement)
      }
    },
  }],
})

function percentiles(samples) {
  samples.sort((a, b) => a - b)
  const percentile = p => +samples[Math.ceil(samples.length * p) - 1].toFixed(1)
  return { n: samples.length, p50: percentile(0.5), p95: percentile(0.95) }
}

async function measure(browser, pages) {
  const context = await browser.newContext()
  const url = server.resolvedUrls.local[0] + 'benchmark'
  await context.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>LocalVault</title>' }))
  const page = await context.newPage()
  await page.goto(url)
  const passage = '观测员沿河道布置多个水位测点，每天在相同时间记录读数。整理记录时按日期逐行排列，再比对上下游水位的变化。'
  const text = Array.from({ length: pages }, (_, i) => String(i + 1).padStart(4, '0') + ' ' + passage.repeat(4))
  const anchor = '观测小组每天早晨七点记录水位。'
  const state = await page.evaluate(async ({ text, anchor, memory }) => {
    const { localRequest: request } = await import('/src/localVault.ts')
    const chapter = '观测'
    const { id } = await request('', 'POST', { subject: '地理', chapter })
    const path = '/' + id
    const doc = await request(path + '/documents', 'POST', { name: '水位.txt', text: anchor })
    const startImport = performance.now()
    const other = await request(path + '/documents', 'POST', { name: '测点.txt', text: text.join('\n\n') })
    const importMs = performance.now() - startImport
    if (other.page_count !== text.length) throw new Error('Unexpected background document length')
    const prompt = '观测小组在早晨七点记录水位吗？'
    await request(path + '/questions', 'POST', { document_id: doc.id, page: 1, topic: chapter, prompt,
      options: ['√', '×'], answer: '√', confirm: true })
    const quiz = await request(path, 'PATCH', {
      generate_quiz: { chapters: [chapter], topics: [chapter], count: 1, output_language: 'zh-CN' },
    })
    if (quiz.questions.length !== 1 || quiz.questions[0].prompt !== prompt)
      throw new Error('Expected one fixed question, received ' + JSON.stringify(quiz.questions))
    const full = [], narrow = []
    let draft = quiz.draft
    for (let pair = -4; pair < 40; pair++) {
      for (const samples of memory ? [narrow] : pair % 2 ? [narrow, full] : [full, narrow]) {
        globalThis.draftProjection = samples === full ? undefined : 'draft'
        const change = { ...draft, sheet: draft.sheet === '√' ? '×' : '√' }
        const start = performance.now()
        const saved = await request(path + '/draft', 'PUT', change)
        const elapsed = performance.now() - start
        if (saved.revision !== draft.revision + 1 || saved.sheet !== change.sheet || saved.batch_token !== draft.batch_token)
          throw new Error('Invalid draft revision, sheet or batch')
        if (pair >= 0) samples.push(elapsed)
        draft = saved
      }
    }
    return { path, draft, full, narrow, importMs }
  }, { text, anchor, memory })
  assert.equal(transformed.size, 2, 'Expected both benchmark transformations')
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto(url)
  const restored = await reopened.evaluate(async path => {
    const { localRequest: request } = await import('/src/localVault.ts')
    const { draft, questions } = await request(path, 'GET')
    await request(path + '/submissions', 'POST', { ...draft, confirm_submission: true })
    const { cards } = await request(path, 'PATCH', { study_mode: 'learn_then_test' })
    return { draft, count: questions.length, bodies: cards.map(card => card.body) }
  }, state.path)
  assert.deepEqual(restored.draft, state.draft)
  assert.equal(restored.count, 1)
  assert.deepEqual(restored.bodies, [anchor, ...text])
  await context.close()
  return { pages, chars: text[0].length, importMs: state.importMs,
    full: memory ? undefined : percentiles(state.full), narrow: percentiles(state.narrow),
    revision: restored.draft.revision, verifiedPages: restored.bodies.length }
}

// Sample only the disposable Chrome instance, including new workers and renderers after reload.
async function memoryRun(browser) {
  assert.equal(process.platform, 'win32', 'The memory sampler uses PowerShell on Windows')
  const session = await browser.newBrowserCDPSession()
  const sampler = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    while ($null -ne ($ids = [Console]::ReadLine())) {
      $processes = Get-Process -Id ([int[]]$ids.Split(',')) -ErrorAction SilentlyContinue
      if (!$processes) { throw 'Browser already closed' }
      [Console]::WriteLine(($processes | Measure-Object PrivateMemorySize64 -Sum).Sum)
    }`], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const readings = createInterface({input:sampler.stdout})[Symbol.asyncIterator]()
  async function sample() {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo')
    sampler.stdin.write([...new Set(processInfo.map(p => p.id))].join(',') + '\n')
    const bytes = Number((await readings.next()).value)
    assert(bytes > 0, 'Missing browser memory sample')
    return bytes / 1024 ** 2
  }
  try {
    const baseline = await sample()
    let finished = false
    const workload = measure(browser, 1000).finally(() => { finished = true })
    const samples = []
    const [result] = await Promise.all([workload, (async () => {
      while (!finished) {
        samples.push(await sample())
        await delay(100)
      }
    })()])
    console.log(result, { samples: samples.length, baselineMiB: baseline, peakMiB: Math.max(...samples) })
  } finally {
    sampler.stdin.end()
    await session.detach()
  }
}

await server.listen()
try {
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
  try {
    console.log(process.platform, process.arch, process.version, browser.version(), 'ms')
    if (memory) await memoryRun(browser)
    else for (const pages of [100, 1000]) console.log(await measure(browser, pages))
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
