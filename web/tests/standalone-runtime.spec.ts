import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { pick, openPane, openSettings } from './nav'
import { expect, test } from '@playwright/test'

for (const en of [false, true]) test('model order and recovery ' + (en ? 'en' : 'zh'), async ({ page }) => {
  const t = (zh: string, english: string) => en ? english : zh
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  await page.emulateMedia({ colorScheme: en ? 'dark' : 'light' })
  const calls: string[] = []
  const limits: number[] = []
  const streams: { messages: { content: unknown }[]; tools?: unknown[] }[] = []
  let resume: () => void
  const pause = new Promise<void>(resolve => { resume = resolve })
  await page.route('https://*.example/**', async route => {
    const body = route.request().postDataJSON()
    calls.push(body.model)
    if (body.stream) {
      streams.push(body)
      limits.push(body.max_tokens)
      if (body.model === 'study') return route.fulfill({ status: 503 })
      if (limits.length === 3) await pause
      const choice = limits.length === 2
        ? { delta: en ? {} : { content: '<think>hidden' }, finish_reason: 'length' }
        : { delta: { content: 'Recovered.' }, finish_reason: 'stop' }
      const usage = { prompt_tokens: 90, completion_tokens: 31, prompt_tokens_details: { cached_tokens: 45 },
        completion_tokens_details: { reasoning_tokens: 9 } }
      return route.fulfill({ contentType: 'text/event-stream',
        body: 'data: ' + JSON.stringify({ choices: [choice], usage }) + '\n\ndata: [DONE]\n\n' })
    }
    return route.fulfill({ json: { choices: [{ message: { content: 'OK' } }] } })
  })
  await page.goto('/')
  await openSettings(page)
  if (en) await pick(page.getByLabel('界面语言'), 'en-US')
  await button(t('模型与检索', 'Models and retrieval')).click()
  await page.getByLabel(t('服务地址', 'Provider URL')).fill('https://first.example/v1')
  await page.getByLabel(t('主模型', 'Main model')).fill('study')
  await page.getByLabel(t('任务模型', 'Task model')).fill('quick')
  const policy = page.getByLabel(t('推理耗尽额度时', 'When reasoning uses all output tokens'))
  await pick(policy, 'increase_output_budget')
  for (const model of ['second', 'third']) {
    await button(t('添加备用模型', 'Add backup model')).click()
    await page.locator('input[name="backupURL"]').last().fill('https://' + model + '.example/v1')
    await page.locator('input[name="backupModel"]').last().fill(model === 'third' ? 'anthropic/third' : model)
  }
  await button(t('上移备用模型 2', 'Move backup 2 up')).click()
  await button(t('检查并保存', 'Check and save')).click()
  await expect(page.getByText(t('连接成功，已保存。', 'Connected and saved.'))).toBeVisible()
  expect(calls).toEqual(['study', 'quick', 'anthropic/third', 'second'])
  await page.reload()
  await openSettings(page)
  await button(t('模型与检索', 'Models and retrieval')).click()
  await expect(policy).toHaveValue('increase_output_budget')
  await expect(page.locator('input[name="backupModel"]').first()).toHaveValue('anthropic/third')
  await policy.focus()
  await policy.evaluate(el => el.closest('section')!.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: test.info().outputPath('models.png') })
  await button(t('移除备用模型 2', 'Remove backup 2')).click()
  await expect(page.locator('input[name="backupModel"]')).toHaveCount(1)
  await button(t('关闭设置', 'Close settings')).click()
  await openPane(page, t('学习主区', 'Study') as '学习主区' | 'Study')
  const tutor = page.getByRole('region', { name: t('AI 辅导', 'AI tutor') })
  await tutor.getByLabel(t('向 AI 追问', 'Ask the tutor')).fill('What is a stack?')
  await button(t('预览外发', 'Preview request')).click()
  const preview = tutor.getByRole('region', { name: t('外发预览', 'Request preview') })
  const backup = preview.getByRole('checkbox', { name: /third/ })
  await expect(backup).toBeVisible()
  await backup.check()
  await button(t('取消外发', 'Cancel request')).click()
  await button(t('预览外发', 'Preview request')).click()
  await expect(backup).not.toBeChecked()
  expect(limits).toEqual([])
  await backup.check()
  await button(t('授权并发送', 'Allow and send')).click()
  const retry = tutor.getByText(t('推理已耗尽输出额度，正在重试…', 'Reasoning used all output tokens. Retrying…'))
  await expect(retry).toBeVisible()
  await retry.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('retry.png') })
  resume!()
  await expect(tutor).toContainText('Recovered.')
  await expect(tutor).not.toContainText('hidden')
  expect(calls.slice(4)).toEqual(['study', 'anthropic/third', 'anthropic/third'])
  expect(JSON.stringify(streams[0])).not.toContain('cache_control')
  expect(streams[1].messages[0].content).toEqual([
    { type: 'text', text: streams[0].messages[0].content, cache_control: { type: 'ephemeral' } },
  ])
  expect(streams[2].messages).toEqual(streams[1].messages)
  expect(limits).toEqual([4096, 4096, 8192])
  await expect(tutor.getByRole('status')).toHaveText(t('回答完成','Answer complete'))
  await tutor.getByText('Recovered.').scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('recovery.png') })
  const usage = await page.evaluate(async () => {
    const { localRequest } = await import('../src/localVault.ts')
    return localRequest<Record<string, number>[]>('/usage','GET')
  })
  expect(usage).toHaveLength(2)
  for (const row of usage) {
    expect(row).toMatchObject({ prompt: 90, completion: 31, cached: 45, reasoning: 9 })
    expect(Object.values(row).every(Number.isSafeInteger)).toBe(true)
    expect(row.first_ms).toBeGreaterThanOrEqual(0)
    expect(row.first_ms).toBeLessThanOrEqual(row.duration_ms)
  }
  await openSettings(page)
  const search = page.getByRole('searchbox', { name: t('搜索设置', 'Search settings') })
  await search.fill(t('用量', 'usage'))
  await search.press('Enter')
  const summary = page.getByText(t('本机用量', 'Device usage'), { exact: true })
  await expect(summary).toBeFocused()
  const totals = page.getByRole('region', { name: t('本机用量', 'Device usage') })
  await expect(totals).toBeVisible()
  await expect(totals.getByRole('definition')).toHaveText(['180', '62', '90', '18', /\d+ ms/, /\d+ ms/])
  await expect(totals).not.toContainText(/Recovered|stack|example|hidden/)
})

test('continuation replays reasoning only on the original model and interruptions never switch', async ({ page }) => {
  const sent: { model: string; messages: object[] }[] = []
  const fragments = [
    { delta: { reasoning_content: 'private', content: 'one' }, finish_reason: 'length' },
    { delta: { content: 'two<Thinking>internal</Thinking><think>unfinished' }, finish_reason: 'stop' },
    { delta: { content: 'partial' } },
    { delta: { tool_calls: {} }, finish_reason: 'tool_calls' },
  ]
  await page.route('https://*.example/**', route => {
    const body = route.request().postDataJSON()
    if (!body.stream) return route.fulfill({ json: { choices: [{ message: { content: 'OK' } }] } })
    sent.push(body)
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' +
      JSON.stringify({ choices: [fragments.shift()] }) + '\n\n' + (sent.length === 3 ? '' : 'data: [DONE]\n\n') })
  })
  await page.goto('/')
  await openSettings(page)
  await page.getByRole('button', { name: '模型与检索' }).click()
  await page.getByLabel('服务地址').fill('https://first.example/v1')
  await page.getByLabel('主模型').fill('tutor')
  await page.getByLabel('任务模型').fill('quick')
  await page.getByRole('button', { name: '添加备用模型' }).click()
  await page.getByLabel('备用地址').fill('https://second.example/v1')
  await page.getByLabel('模型名称').fill('backup')
  await page.getByRole('button', { name: '检查并保存' }).click()
  await expect(page.getByText('连接成功，已保存。')).toBeVisible()
  const result = await page.evaluate(async () => {
    const { request, tutorStream } = await import('../src/api.ts')
    const [{ id }] = await request<import('../src/api').Space[]>('')
    const path = '/' + id + '/tutor/preview'
    const preview = (context?: string) => request<import('../src/api').TutorPreview>(path, 'POST',
      { query: 'stack', output_language: 'en-US', model_role: 'main', context })
    const run = (token: string) => tutorStream(id, token, new AbortController().signal, () => {}, () => {}, undefined, [0])
    const { context } = await run((await preview()).token)
    const { history, token } = await preview(context)
    const interrupted = await run(token).then(() => false, e => e instanceof TypeError)
    const malformed = await run(token).then(() => false, e => e instanceof TypeError)
    await request('/' + id + '/tutor/consent', 'DELETE')
    const revoked = await run(token).then(() => false, e => e instanceof Error)
    return { history, interrupted, malformed, revoked }
  })
  expect(result.history[1]).toEqual({ role: 'assistant', content: 'onetwo' })
  expect(result.interrupted && result.malformed && result.revoked).toBe(true)
  expect(sent.map(s => s.model)).toEqual(['tutor', 'tutor', 'tutor', 'tutor'])
  expect(sent[1].messages.at(-2)).toEqual({ role: 'assistant', content: 'one', reasoning_content: 'private' })
  expect(sent[2].messages.slice(1, -1)).toEqual(result.history)
})

test('only complete validated clarification cards are actionable, and corrections are bounded', async ({ page }) => {
  const question = { id: 'unit', prompt: 'Choose one', options: ['A', 'B'], multi_select: false, allow_free_text: true }
  const valid = JSON.stringify({ questions: [question] })
  const replies = [
    { args: '{}' }, { args: valid }, { args: valid.slice(0, -2) }, { args: '{}' }, { args: '{}' },
    { args: valid.replace('false', '0') }, { args: valid, truncated: true }, { args: valid, earlyFinish: true },
  ]
  const sent: { tools: unknown[]; prompt_cache_key: string }[] = []
  await page.route('https://cards.example/**', route => {
    const body = route.request().postDataJSON()
    if (!body.stream) return route.fulfill({ json: { choices: [{ message: { content: 'OK' } }] } })
    sent.push(body)
    const { args, truncated, earlyFinish } = replies.shift()!
    const frames = [
      { delta: { tool_calls: [{ index: 0, id: 'q', type: 'function', function: { name: 'ask_user', arguments: args.slice(0, 1) } }] },
        finish_reason: earlyFinish ? 'length' : null },
      { delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(1) } }] }, finish_reason: truncated ? 'length' : 'tool_calls' },
    ]
    return route.fulfill({ contentType: 'text/event-stream', body: frames.map(choice => 'data: ' +
      JSON.stringify({ choices: [choice] }) + '\n\n').join('') +
      'data: {"choices":[],"usage":{"prompt_tokens":19,"completion_tokens":4}}\n\ndata: [DONE]\n\n' })
  })
  await page.goto('/')
  await openSettings(page)
  await page.getByRole('button', { name: '模型与检索' }).click()
  await page.getByLabel('服务地址').fill('https://cards.example/v1')
  await page.getByLabel('主模型').fill('tutor')
  await page.getByLabel('任务模型').fill('quick')
  await page.getByRole('button', { name: '检查并保存' }).click()
  await expect(page.getByText('连接成功，已保存。')).toBeVisible()
  const result = await page.evaluate(async () => {
    const { request, tutorStream } = await import('../src/api.ts')
    const [{ id }] = await request<import('../src/api').Space[]>('')
    const path = '/' + id + '/tutor/preview'
    const body = { query: 'stack', output_language: 'en-US', model_role: 'main' }
    const { token } = await request<import('../src/api').TutorPreview>(path, 'POST', body)
    const drafts: string[] = [], complete: import('../src/api').AskUser[] = []
    const run = () => tutorStream(id, token, new AbortController().signal, () => {}, () => {},
      (card, draft) => draft ? drafts.push(card.call_id) : complete.push(card))
    const { context } = await run()
    const failures: string[] = []
    for (let i = 0; i < 5; i++)
      await run().then(() => failures.push('accepted'), e => failures.push(e.name))
    const next = await request<import('../src/api').TutorPreview>(path, 'POST', { ...body, context })
    return { drafts, complete, failures, history: next.history }
  })
  expect(result.complete).toEqual([{ call_id: 'q', questions: [question] }])
  expect(result.drafts).toContain('q')
  expect(result.failures).toEqual(Array(5).fill('TypeError'))
  expect(result.history[1].content).toContain('Choose one')
  expect(sent).toHaveLength(8)
  expect(sent[0].tools).toHaveLength(1)
  expect(sent[0].tools).toEqual(sent[1].tools)
  expect(sent[0].prompt_cache_key).toEqual(sent[1].prompt_cache_key)
})

for (const en of [false, true]) test('clarification, queue and turn navigation ' + (en ? 'en' : 'zh'), async ({page}, info) => {
  const t = (zh: string, english: string) => en ? english : zh
  const sent: {messages: {role: string; content: string}[]}[] = []
  const questions = [
    {id: 'level', prompt: t('从哪里开始？','Where to start?'), options: ['A','B'], multi_select:false, allow_free_text:false},
    {id: 'topics', prompt: t('选择要复习的结构','Pick structures'), options:['Stack','Queue'], multi_select:true, allow_free_text:true},
    {id: 'why', prompt: t('补充要求','Any details?'), options:[], multi_select:false, allow_free_text:true},
  ]
  const args = JSON.stringify({questions})
  const split = args.indexOf('"topics"') + 4
  let stream: ServerResponse
  const frame = (delta: object, finish_reason: string | null = null) =>
    'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n'
  const done = 'data: [DONE]\n\n'
  const server = createServer(async (req,res) => {
    res.setHeader('Access-Control-Allow-Origin','*')
    res.setHeader('Access-Control-Allow-Headers','Content-Type')
    if (req.method === 'OPTIONS') return res.end()
    let body = ''
    for await (const chunk of req) body += chunk
    const call = JSON.parse(body)
    if (!call.stream) return res.end(JSON.stringify({choices:[{message:{content:'OK'}}]}))
    sent.push(call)
    res.writeHead(200, {'Content-Type':'text/event-stream'})
    if (sent.length !== 1) return res.end(frame({content:'Reply ' + sent.length}, 'stop') + done)
    stream = res
    res.write(frame({tool_calls:[{index:0,id:'choose',type:'function',function:{
      name:'ask_user',arguments:args.slice(0,split),
    }}]}))
  })
  server.listen(0, '127.0.0.1')
  await once(server,'listening')
  try {
    const addr = server.address() as import('node:net').AddressInfo
    await page.goto('/')
    await openSettings(page)
    if (en) await pick(page.getByLabel('界面语言'), 'en-US')
    const button = (name:string) => page.getByRole('button',{name,exact:true}).first()
    await button(t('模型与检索','Models and retrieval')).click()
    await page.getByLabel(t('服务地址','Provider URL')).fill('http://127.0.0.1:' + addr.port + '/v1')
    await page.getByLabel(t('主模型','Main model')).fill('tutor')
    await page.getByLabel(t('任务模型','Task model')).fill('quick')
    await button(t('检查并保存','Check and save')).click()
    await expect(page.getByText(t('连接成功，已保存。','Connected and saved.'))).toBeVisible()
    await button(t('关闭设置','Close settings')).click()
    await openPane(page, t('学习主区','Study') as '学习主区'|'Study')
    const tutor = page.getByRole('region',{name:t('AI 辅导','AI tutor')})
    const ask = tutor.getByLabel(t('向 AI 追问','Ask the tutor'))
    const preview = tutor.getByRole('region',{name:t('外发预览','Request preview')})
    const send = preview.getByRole('button',{name:t('授权并发送','Allow and send')})
    await ask.fill('Explain stacks')
    await button(t('预览外发','Preview request')).click()
    const budget = preview.getByRole('group',{name:t('上下文用量','Context budget')})
    await budget.locator('summary').click()
    await expect(budget.locator('svg')).toHaveCSS('width','16px')
    for (const part of en ? ['System', 'Memory', 'Materials', 'Messages'] : ['系统指令','记忆','资料','消息'])
      await expect(budget).toContainText(part)
    await expect(budget).toContainText('%')
    await budget.evaluate(el=>el.scrollIntoView({block:'center'}))
    await page.screenshot({path:info.outputPath('budget.png')})
    await send.click()
    const card = tutor.getByRole('group',{name:questions[0].prompt})
    await expect(card.getByLabel('B',{exact:true})).toBeDisabled()
    await expect(tutor.getByText(questions[1].prompt)).toHaveCount(0)
    const next = ask
    await expect(tutor.getByLabel(t('下一条追问','Next question'))).toHaveCount(0)
    for (const text of ['Drop me', 'Compare queues']) {
      await next.fill(text)
      await next.press('Enter')
    }
    const queue = tutor.getByRole('region',{name:t('追问队列','Queued questions')})
    await expect(queue).toContainText(t('等待回答','Waiting for reply'))
    await queue.getByRole('button',{name:t('撤回','Withdraw')}).first().click()
    await expect(queue).not.toContainText('Drop me')
    stream!.end(frame({tool_calls:[{index:0,function:{arguments:args.slice(split)}}]},'tool_calls') + done)
    await card.getByLabel('B',{exact:true}).check()
    await tutor.getByLabel('Stack',{exact:true}).check()
    await tutor.getByLabel('Queue',{exact:true}).check()
    await tutor.getByRole('group',{name:questions[2].prompt}).getByRole('textbox').fill('Short example')
    await card.evaluate(el=>el.scrollIntoView({block:'start'}))
    await page.screenshot({path:info.outputPath('clarify.png')})
    await button(t('提交选择','Submit answers')).click()
    await expect(tutor.getByRole('radio')).toHaveCount(0)
    await expect(queue).toContainText('Short example')
    await expect(queue).toContainText(t('待发送','Ready to send'))
    expect(sent).toHaveLength(1)
    for (const [i,index] of [1,0].entries()) {
      await queue.getByRole('button',{name:t('预览追问','Review question')}).nth(index).click()
      await expect(preview).toContainText('Explain stacks')
      await expect(preview).not.toContainText('Drop me')
      await send.click()
      await expect(tutor.getByText('Reply ' + (i+2),{exact:true})).toBeVisible()
    }
    expect(sent).toHaveLength(3)
    const result = JSON.parse(sent[1].messages.at(-1)!.content).query
    expect(result).toContain('B')
    expect(result).toContain('Stack')
    expect(result).toContain('Queue')
    expect(result).toContain('Short example')
    const nav = tutor.getByRole('navigation',{name:t('对话导航','Turn navigation'),includeHidden:true})
    await ask.focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(tutor.getByText('Compare queues',{exact:true})).toBeFocused()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(tutor.getByText(result,{exact:true})).toBeFocused()
    await page.keyboard.press('Alt+ArrowDown')
    await expect(tutor.getByText('Compare queues',{exact:true})).toBeFocused()
    if (info.project.name === 'desktop') {
      await nav.getByRole('button').first().hover()
      await expect(nav.getByText('Explain stacks')).toBeVisible()
    } else await expect(nav).toBeHidden()
    await expect(tutor).toHaveJSProperty('scrollWidth',await tutor.evaluate(el=>el.clientWidth))
    await page.screenshot({path:info.outputPath('turns.png')})
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
