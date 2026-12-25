import { openSettings } from './nav'
import { expect, test, type Page } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'

// Convert the closed browser snapshot, including any uncheckpointed commits, to a legacy single file.
async function legacyVault(page: Page, file: string) {
  const snapshot = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const entries: [string, number[]][] = []
    for await (const handle of root.values()) {
      if (handle.kind === 'file' && (handle.name === 'verafolio.db' || handle.name === 'verafolio.db-wal')) {
        const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer())
        entries.push([handle.name.slice('verafolio.db'.length), Array.from(bytes)])
      }
    }
    return entries
  })
  for (const [suffix,bytes] of snapshot) writeFileSync(file + suffix, Uint8Array.from(bytes))
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=DELETE')
  if (snapshot.some(([suffix]) => suffix === '-wal')) {
    await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('verafolio.db-wal'))
  }
  return db
}

test('a prior vault replays duplicated scores and a reopened draft without changing history', async ({page}, info) => {
  await page.goto('/appearance.js')
  const path = '/src/localVault.ts'
  const {id,result,memory,archive} = await page.evaluate(async path => {
    const {localRequest:run} = await import(path)
    const {id} = await run('','POST',{subject:'Ocean',chapter:'Tides'})
    await run('/'+id+'/documents','POST',{name:'Coast',text:'High tide\n\nLow tide'})
    const {draft} = await run('/'+id,'PATCH',{study_mode:'direct_test'})
    const result = await run('/'+id+'/submissions','POST',{...draft,sheet:'√,×?',confirm_submission:true})
    return {id,result,memory:await run('/'+id+'/memory','GET'),archive:await run('/sync','GET')}
  },path)
  await page.reload()
  const file = info.outputPath('prior-scores.db')
  const db = await legacyVault(page, file)
  db.exec('PRAGMA user_version=4')
  const peer = randomUUID()
  let time = archive.events.at(-1).hlc[0]
  for (const e of [...archive.events]) {
    if (e.space_id !== id || !(e.entity_id === 'batch' || e.entity_kind === 'attempts')) continue
    const event = {...structuredClone(e),event_id:randomUUID(),device_id:peer,hlc:[++time,0]}
    if (event.entity_kind === 'attempts') {
      event.payload.id = event.entity_id = randomUUID()
      db.prepare('INSERT INTO attempts VALUES(?,?,?)').run(id,event.entity_id,JSON.stringify(event.payload))
    } else if (!event.payload.value.submitted) {
      db.prepare("UPDATE spaces SET session=json_set(session,'$.batch',json(?)) WHERE id=?")
        .run(JSON.stringify(event.payload.value),id)
    }
    db.prepare('INSERT INTO sync_envelopes VALUES(NULL,?,?,0,?)').run(event.event_id,id,JSON.stringify(event))
    archive.events.push(event)
  }
  db.close()
  const restored = await page.evaluate(async ({path,bytes,id}) => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle('verafolio.db')
    const writer = await handle.createWritable()
    await writer.write(Uint8Array.from(bytes))
    await writer.close()
    const {localRequest:run} = await import(path)
    return {result:(await run('/'+id,'GET')).result,memory:await run('/'+id+'/memory','GET'),
      archive:await run('/sync','GET')}
  },{path,bytes:Array.from(readFileSync(file)),id})
  expect(restored.result).toEqual(result)
  expect(restored.memory).toEqual(memory)
  expect(restored.archive).toEqual(archive)
})

test('a prior vault compacts document tombstones before the first sync', async ({page}, info) => {
  const path = info.outputPath('old.db')
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA user_version=3;
    CREATE TABLE sync_envelopes(seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE,
      space_id TEXT, tombstone INTEGER, body TEXT);
    CREATE TABLE sync_blobs(hash TEXT PRIMARY KEY, data TEXT);`)
  const space = randomUUID(), device = randomUUID(), doc = randomUUID()
  const hash = createHash('sha256').update('Old notes').digest('hex')
  db.prepare('INSERT INTO sync_blobs VALUES (?,?)').run(hash,Buffer.from('Old notes').toString('base64'))
  for (const op of ['put','delete']) {
    const event = {event_id:randomUUID(),space_id:space,device_id:device,entity_id:doc,entity_kind:'documents',
      hlc:[op === 'put' ? 1 : 2,0],op,blob_hashes:op === 'put' ? [hash] : [],
      payload:op === 'put' ? {id:doc,name:'Old notes',page_count:1,scan_pages:[],topics:[],source_hash:hash} : {}}
    db.prepare('INSERT INTO sync_envelopes VALUES(NULL,?,?,0,?)').run(event.event_id,space,JSON.stringify(event))
  }
  db.close()
  await page.goto('/appearance.js')
  const snapshot = await page.evaluate(async ({bytes,path}) => {
    const root = await navigator.storage.getDirectory()
    const writer = await (await root.getFileHandle('verafolio.db',{create:true})).createWritable()
    await writer.write(Uint8Array.from(bytes))
    await writer.close()
    return (await import(path)).localRequest('/sync','GET')
  }, {bytes:Array.from(readFileSync(path)),path:'/src/localVault.ts'})
  expect(snapshot).toEqual({events:[expect.objectContaining({op:'delete',entity_id:doc})],blobs:{}})
})

test('LocalVault reopens a prior installation without forking device history or overwriting a different vault', async ({ page }, info) => {
  await page.goto('/')
  const path = '/src/localVault.ts'
  const before = await page.evaluate(async path => {
    const { localRequest } = await import(path)
    const { id } = await localRequest('', 'POST', { subject: 'Orbit', chapter: 'Earth' })
    await localRequest('/'+id+'/documents/stream', 'POST', {
      file: new File(['Moonlight'], 'Moon.md'), stage: async () => {},
    })
    return localRequest('/sync','GET')
  }, path)
  await page.goto('/appearance.js')
  const file = info.outputPath('prior-installation.db')
  const db = await legacyVault(page, file)
  db.exec('DROP VIEW sync_commit; CREATE TABLE sync_commit (data TEXT NOT NULL); PRAGMA page_size=4096; VACUUM')
  db.close()
  // Simulate an older installation and a different file at the new destination.
  await page.evaluate(async bytes => {
    const root = await navigator.storage.getDirectory()
    const fresh = await root.getFileHandle('verafolio.db')
    const legacy = await root.getFileHandle('openmind.db', { create: true })
    const writer = await legacy.createWritable()
    await writer.write(Uint8Array.from(bytes))
    await writer.close()
    const other = await fresh.createWritable()
    await other.write('Other vault')
    await other.close()
  },Array.from(readFileSync(file)))
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('无法打开本机资料库')
  await expect(page.getByRole('alert')).toContainText('请分别备份')
  await expect(page.getByRole('alert')).not.toContainText(/[a-z]/i)
  await page.evaluate(() => localStorage.setItem('verafolio:ui-language', 'en-US'))
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Multiple databases found. Back up each')
  await expect(page.getByRole('alert')).not.toContainText(/\p{Script=Han}/u)
  await expect(page.getByLabel('Server URL')).toBeHidden()
  await page.keyboard.press('Tab')
  const retry = page.getByRole('button', { name: 'Retry', exact: true })
  await expect(retry).toBeFocused()
  const other = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const file = await root.getFileHandle('verafolio.db')
    const text = await (await file.getFile()).text()
    await root.removeEntry('verafolio.db')
    return text
  })
  expect(other).toBe('Other vault')
  await retry.press('Enter')
  await expect(page.getByRole('option', { name: 'Orbit · Earth' })).toHaveCount(1)
  const snapshot = () => page.evaluate(async path => (await import(path)).localRequest('/sync','GET'), path)
  expect(await snapshot()).toEqual(before)
  await page.evaluate(async path => (await import(path)).localRequest('', 'POST', {subject:'Ocean',chapter:'Tides'}), path)
  await page.reload()
  const after = await snapshot()
  expect(after.events.length).toBeGreaterThan(before.events.length)
  expect(after.events.at(-1).device_id).toBe(before.events[0].device_id)
})

test('a browser without synchronous file access leaves the original vault in place', async ({page}) => {
  await page.goto('/appearance.js')
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const writer = await (await root.getFileHandle('openmind.db', {create:true})).createWritable()
    await writer.write('Original vault')
    await writer.close()
  })
  await page.route('**/*.worker.*', async route => {
    const response = await route.fetch()
    const disable = "Reflect.deleteProperty(FileSystemFileHandle.prototype, 'createSyncAccessHandle')\n"
    await route.fulfill({ response, body: disable + await response.text() })
  })
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('请更新原浏览器')
  await expect(page.getByRole('alert')).not.toContainText(/[a-z]/i)
  await page.evaluate(() => localStorage.setItem('openmind:ui-language', 'en-US'))
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Update the original browser')
  await expect(page.getByRole('alert')).not.toContainText(/\p{Script=Han}/u)
  const files = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const original = await root.getFileHandle('openmind.db')
    const names = []
    for await (const name of root.keys()) names.push(name)
    return { original: await (await original.getFile()).text(), names,
      databases: (await indexedDB.databases()).map(db => db.name) }
  })
  expect(files).toEqual({ original:'Original vault', names:['openmind.db'], databases:['verafolio'] })
})

test('native startup shows recovery steps in the UI language without database details', async ({page}) => {
  await page.goto('/appearance.js')
  await page.addInitScript(() => {
    Object.assign(window, { isTauri:true, __TAURI_INTERNALS__:{
      async invoke(command:string) {
        if (command !== 'connect_vault') throw new Error('Unexpected native command')
        throw sessionStorage.getItem('failure')
      },
    }})
  })
  for (const [failure,zh,en] of [
    ['multiple_databases','请分别备份','Back up each database'],
    ['missing_database','未找到资料库','The database is missing'],
    ['mismatched_attachments','附件与资料库不匹配','Attachments do not match'],
    ['SQLITE_CANTOPEN ' + ['', 'tmp', 'fixture.db'].join('/'),'检查存储权限和剩余空间','Check storage permissions and free space'],
  ]) {
    await page.evaluate(failure => {
      sessionStorage.setItem('failure', failure)
      localStorage.setItem('verafolio:ui-language', 'zh-CN')
    }, failure)
    await page.goto('/')
    await expect(page.getByRole('alert')).toContainText(zh)
    await expect(page.getByRole('alert')).not.toContainText(/[a-z]/i)
    await page.evaluate(() => localStorage.setItem('verafolio:ui-language', 'en-US'))
    await page.reload()
    await expect(page.getByRole('alert')).toContainText(en)
    await expect(page.getByRole('alert')).not.toContainText(/\p{Script=Han}|SQLITE|fixture\.db/u)
  }
})

test('preferences from a previous profile survive a restart alongside newer changes', async ({page}, info) => {
  await page.goto('/appearance.js')
  await page.evaluate(() => {
    localStorage.setItem('openmind.theme','dark')
    localStorage.setItem('openmind:ui-language','en-US')
    localStorage.setItem('openmind:name','Learner')
    localStorage.setItem('verafolio:name','Orbit')
    localStorage.setItem('openmind:goal','Physics')
    localStorage.setItem('openmind:sync-state','pending')
  })
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  await openSettings(page)
  await expect(page.getByLabel('Display name')).toHaveValue('Orbit')
  await expect(page.getByLabel('Study goal')).toHaveValue('Physics')
  await page.getByLabel('Study goal').fill('Astronomy')
  await page.reload()
  await openSettings(page)
  await expect(page.getByLabel('Study goal')).toHaveValue('Astronomy')
  await page.screenshot({path:info.outputPath('restored-profile.png')})
})

test('connection credentials stay scoped to their original profile and server', async ({page}) => {
  await page.goto('/appearance.js')
  const server = 'https://hub.invalid'
  await page.evaluate(async server => {
    sessionStorage.setItem('openmind:' + server, 'test-token')
    await new Promise<void>((resolve,reject) => {
      const request = indexedDB.open('openmind', 2)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('drafts')
        request.result.createObjectStore('settings').put(server, 'server')
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => { request.result.close(); resolve() }
    })
  }, server)
  await page.route(server + '/api/**', route => route.fulfill({status:401,headers:{'Access-Control-Allow-Origin':'*'}}))
  const request = page.waitForRequest(server + '/api/spaces', {timeout:5000})
  await page.goto('/')
  expect((await request).headers().authorization).toBe('Bearer test-token')
  await expect(page.getByRole('alert')).toContainText('访问令牌无效')
  await page.evaluate(() => localStorage.setItem('verafolio:ui-language', 'en-US'))
  await page.reload()
  await expect(page.getByRole('alert')).toHaveText('Invalid access token. Check VERAFOLIO_ACCESS_TOKEN.')
  await page.goto('/appearance.js')
  await page.evaluate(async () => {
    localStorage.removeItem('verafolio:ui-language')
    await new Promise<void>((resolve,reject) => {
      const request = indexedDB.open('verafolio', 2)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('drafts')
        request.result.createObjectStore('settings')
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => { request.result.close(); resolve() }
    })
  })
  await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('无法读取本机连接设置')
  await expect(page.getByRole('alert')).toContainText('多份连接设置')
  await expect(page.getByRole('alert')).not.toContainText(/[a-z]/i)
  await page.evaluate(() => localStorage.setItem('verafolio:ui-language', 'en-US'))
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Back up both profiles')
  await expect(page.getByRole('alert')).not.toContainText(/\p{Script=Han}/u)
  await expect(page.getByLabel('Access token (optional)')).toHaveValue('')
  await expect(page.getByLabel('Server URL')).toHaveValue('')
})

test('an older browser without a database list can reopen a prior IndexedDB vault', async ({page}) => {
  await page.addInitScript(() => Reflect.deleteProperty(IDBFactory.prototype, 'databases'))
  await page.goto('/appearance.js')
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('openmind.db', 1)
    request.onsuccess = () => { request.result.close(); resolve() }
    request.onerror = () => reject(request.error)
  }))
  await page.goto('/')
  await expect(page.getByRole('banner')).toContainText('408')
  await page.evaluate(async path => (await import(path)).localRequest('', 'POST', {subject:'Ocean',chapter:'Tides'}), '/src/localVault.ts')
  await page.reload()
  await expect(page.getByRole('option', {name:'Ocean · Tides'})).toHaveCount(1)
})
