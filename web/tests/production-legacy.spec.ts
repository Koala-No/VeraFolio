import { expect, test } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { start } from '../src/syncEngine'
import { openSync } from './nav'

test('a retired quiz leaves its learner draft available in the archive', async ({ page }, info) => {
  const id = '00000000-0000-4000-8000-000000000408'
  const path = info.outputPath('prior.db')
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA user_version=2;
    CREATE TABLE spaces(id TEXT PRIMARY KEY,subject TEXT,chapter TEXT,session TEXT)`)
  const batch = { ids:['stack-order'], batch_token:randomUUID(), sheet:'B', revision:3, submitted:false, aids:[], doubts:{} }
  const session = {...start({'旧资料':['笔记']}), study_mode:'direct_test', batch}
  db.prepare('INSERT INTO spaces VALUES (?,?,?,?)').run(id,'旧资料','笔记',JSON.stringify(session))
  db.close()
  await page.goto('/appearance.js')
  await page.evaluate(async bytes => {
    const root = await navigator.storage.getDirectory()
    const writer = await (await root.getFileHandle('verafolio.db',{create:true})).createWritable()
    await writer.write(Uint8Array.from(bytes))
    await writer.close()
  }, Array.from(readFileSync(path)))
  await page.goto('/space/' + id)
  await expect(page.getByRole('heading',{name:'笔记'})).toBeVisible()
  await expect(page.getByLabel('批量作答')).toHaveCount(0)
  const settings = await openSync(page, '离线归档')
  await settings.getByLabel('旧资料 · 笔记').check()
  const download = page.waitForEvent('download')
  await settings.getByRole('button',{name:'导出所选空间'}).click()
  const zip = unzipSync(readFileSync(await (await download).path()))
  const history = JSON.parse(Buffer.from(zip['history.json']).toString())
  expect(history).toContainEqual(expect.objectContaining({entity_id:'batch',payload:{value:batch}}))
})
