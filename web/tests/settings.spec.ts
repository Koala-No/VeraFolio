import { pick, openPane, openSettings } from './nav'
import { expect, test } from '@playwright/test'

test('hub readiness uses the managed provider and respects the independent language controls', async ({ page, request }) => {
  const created = await request.post('/api/spaces', { data: { subject: '地理', chapter: '经纬线' } })
  const { id } = await created.json()
  const path = '/api/spaces/' + id
  try {
    const doc = await request.post(path + '/documents', { data: { name: '讲义', text: '经纬线\n经线连接南北两极。' } })
    expect(doc.ok()).toBeTruthy()
    await page.goto('/space/' + id)
    await openSettings(page)
    const drawer = page.getByRole('region', { name: '个人设置' })
    await pick(drawer.getByLabel('界面语言'), 'en-US')
    const panel = page.getByRole('region', { name: 'Personal settings' })
    await panel.getByRole('button', { name: 'Readiness' }).click()
    const statuses = panel.getByRole('list', { name: 'Capability readiness' })
    await expect(statuses).toContainText('AI tutoringReady', { timeout: 15000 })
    await panel.getByText('Models and retrieval', { exact: true }).click()
    await expect(panel).toContainText('Hub-managed credentials')
    await expect(panel).toContainText('verafolio-test')
    await expect(panel.getByLabel('Vector database')).toHaveValue('pgvector')
    await expect(panel.getByLabel('Embedding provider')).toHaveValue('local')
    await expect(panel.getByText('Index ready', {exact:true})).toBeVisible()
    await expect(panel.getByLabel('API key')).toHaveCount(0)
    await expect(panel.getByLabel('Model output language')).toHaveValue('zh-CN')
    await page.keyboard.press('Escape')
    await openPane(page, 'Study')
    const tutor = page.getByRole('region', { name: 'AI tutor' })
    await pick(tutor.getByLabel('Use model'), 'task')
    await tutor.getByLabel('Ask the tutor').fill('经线连接哪里？')
    const outbound = page.waitForRequest('**/tutor/preview')
    await tutor.getByRole('button', { name: 'Preview request' }).click()
    expect((await outbound).postDataJSON()).toMatchObject({ model_role: 'task', output_language: 'zh-CN' })
    await expect(tutor.getByRole('region', { name: 'Request preview' })).toContainText('verafolio-test')
    await page.getByText(/Source inventory.*1/).first().click()
    await expect(page.getByText(/讲义.*1 units.*Parsed/).first()).toBeVisible()
  } finally {
    await request.delete(path)
  }
})
