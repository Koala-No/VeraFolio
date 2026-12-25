import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Workspace } from './localVault'
import type { LocalLink } from './sources'
import type { LocalVaultPort } from './sqlite'
import { indexDocument, purgeSlots, purgeDocument } from './retrieval'
import { revoke } from './providers'
import { forgetFolder } from './folders'
import { tables, start, tick, mergeSync, compactDocuments, project, type SyncEnvelope } from './syncEngine'
import { changed } from './syncStatus'

type Writes = Record<string, Record<string, string | null>>
type LinkUpdate = Pick<LocalLink,'id'|'manifest'|'due'>
type Edit = { link?: LinkUpdate; folder?: {id:string; path:string}; id: string; subject: string; chapter: string; session: string; writes: Writes; replace?: boolean }
type Blobs = Record<string, string>
type Clock = SyncEnvelope['hlc']
export type Archive = { events: SyncEnvelope[]; blobs: Blobs }

export async function installSync(db: LocalVaultPort, version:number, repair:Repair) {
  await db.execute('CREATE TABLE IF NOT EXISTS sync_device (id TEXT PRIMARY KEY, hlc TEXT NOT NULL)')
  await db.execute("INSERT INTO sync_device SELECT ?, '[0,0]' WHERE NOT EXISTS(SELECT * FROM sync_device)", [crypto.randomUUID()])
  await db.execute(`CREATE TABLE IF NOT EXISTS sync_envelopes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT UNIQUE NOT NULL, space_id TEXT NOT NULL,
    tombstone INTEGER NOT NULL, body TEXT NOT NULL)`)
  await db.execute('CREATE INDEX IF NOT EXISTS sync_scope ON sync_envelopes(space_id)')
  if (!isTauri()) await db.execute('CREATE TABLE IF NOT EXISTS sync_blobs (hash TEXT PRIMARY KEY, data TEXT NOT NULL)')
  await db.execute('CREATE TABLE IF NOT EXISTS sync_cursor (endpoint TEXT PRIMARY KEY, cursor INTEGER NOT NULL, seq INTEGER NOT NULL)')
  // The old staging table was emptied by its own insert trigger, never used for durable data.
  const staging = await db.select("SELECT 1 FROM sqlite_schema WHERE name='sync_commit' AND type='table'")
  if (staging.length) {
    if ((await db.select('SELECT 1 FROM sync_commit LIMIT 1')).length) throw new Error('Unapplied vault commit')
    await db.execute('DROP TABLE sync_commit')
  }
  await db.execute('CREATE VIEW IF NOT EXISTS sync_commit(data) AS SELECT NULL WHERE 0')
  await db.execute('DROP TRIGGER IF EXISTS apply_writes')
  await db.execute('DROP TRIGGER IF EXISTS commit_sync')
  const appendEvents = `
    UPDATE sync_device SET hlc=json_extract(NEW.data,'$.hlc');
    INSERT INTO sync_envelopes(event_id, space_id, tombstone, body)
      SELECT value->>'event_id', value->>'space_id', value->>'entity_kind'='spaces' AND value->>'op'='delete', value
      FROM json_each(NEW.data,'$.events');`
  const updateRows = (table:string, space:string, rows:string) => `
      DELETE FROM ${table} WHERE space_id=${space} AND id IN
        (SELECT key FROM json_each(${rows}) WHERE value IS NULL);
      INSERT INTO ${table} (space_id,id,body)
        SELECT ${space}, key, value FROM json_each(${rows}) WHERE value IS NOT NULL
        ON CONFLICT(space_id,id) DO UPDATE SET body=excluded.body;`
  // Read each space ID once. Extracting it from the full document for every row was quadratic.
  await db.execute('CREATE VIEW IF NOT EXISTS sync_edit(space,writes,replacing) AS SELECT NULL,NULL,NULL WHERE 0')
  await db.execute('DROP TRIGGER IF EXISTS commit_edit')
  await db.execute(`CREATE TRIGGER commit_edit INSTEAD OF INSERT ON sync_edit BEGIN
    ${[...tables,'figures'].map(table => `
      DELETE FROM ${table} WHERE NEW.replacing AND space_id=NEW.space;
      ${updateRows(table, 'NEW.space', `NEW.writes, '$.${table}'`)}`).join('')}
  END`)
  // Pen lifts can commit their HLC, log and strokes without opening every other table.
  await db.execute('CREATE VIEW IF NOT EXISTS stroke_commit(data) AS SELECT NULL WHERE 0')
  await db.execute('DROP TRIGGER IF EXISTS commit_strokes')
  await db.execute(`CREATE TRIGGER commit_strokes INSTEAD OF INSERT ON stroke_commit BEGIN
    ${appendEvents}
    ${updateRows('strokes', "NEW.data->>'$.edits[0].id'", "NEW.data, '$.edits[0].writes.strokes'")}
  END`)
  // Autosave changes only the session. Keep its clock and event atomic without scanning the material log.
  await db.execute('CREATE VIEW IF NOT EXISTS batch_commit(data) AS SELECT NULL WHERE 0')
  await db.execute('DROP TRIGGER IF EXISTS commit_batch')
  await db.execute(`CREATE TRIGGER commit_batch INSTEAD OF INSERT ON batch_commit BEGIN
    ${appendEvents}
    UPDATE spaces SET session=NEW.data->>'$.edits[0].session' WHERE id=NEW.data->>'$.edits[0].id';
    SELECT RAISE(ABORT,'Missing draft space') WHERE changes() != 1;
  END`)
  // SQLx may route separate statements to different connections. The trigger commits the whole batch.
  await db.execute(`CREATE TRIGGER commit_sync INSTEAD OF INSERT ON sync_commit BEGIN
    DELETE FROM sync_envelopes WHERE event_id IN (SELECT value FROM json_each(NEW.data,'$.forgotten'));
    DELETE FROM memory WHERE space_id IN
      (SELECT value->>'space_id' FROM json_each(NEW.data,'$.events') WHERE value->>'entity_kind'='memory' AND value->>'op'='delete');
    ${appendEvents}
    INSERT OR IGNORE INTO sync_blobs SELECT key, value FROM json_each(NEW.data,'$.blobs');
    INSERT INTO spaces(id,subject,chapter,session)
      SELECT value->>'id',value->>'subject',value->>'chapter',value->>'session'
      FROM json_each(NEW.data,'$.edits') WHERE true
      ON CONFLICT(id) DO UPDATE SET session=excluded.session;
    INSERT INTO sync_edit SELECT value->>'id', value->'writes', value->>'replace'
      FROM json_each(NEW.data,'$.edits');
    DELETE FROM local_drill_drafts WHERE (space_id,id) IN (
      SELECT value->>'space_id', value->>'entity_id' FROM json_each(NEW.data,'$.events')
      WHERE value->>'entity_kind'='drills' AND value->>'op'='put'
        AND value->>'device_id'=(SELECT id FROM sync_device)
        AND value->>'$.payload.attempt'=local_drill_drafts.body->>'$.attempt');
    UPDATE local_drill_drafts SET body=json_set(body,'$.attempt',1 + COALESCE((
      SELECT d.body->>'$.attempt' FROM drills d
      WHERE d.space_id=local_drill_drafts.space_id AND d.id=local_drill_drafts.id),0))
      WHERE (space_id,id) IN (SELECT value->>'space_id', value->>'entity_id'
        FROM json_each(NEW.data,'$.events') WHERE value->>'entity_kind'='drills');
    INSERT OR REPLACE INTO local_document_folders(space_id,id,path)
      SELECT value->>'id', value->>'$.folder.id', value->>'$.folder.path'
      FROM json_each(NEW.data,'$.edits') WHERE value->>'$.folder.path' IS NOT NULL;
    DELETE FROM local_document_folders WHERE (space_id,id) IN
      (SELECT value->>'space_id', value->>'entity_id' FROM json_each(NEW.data,'$.events')
       WHERE value->>'entity_kind'='documents' AND value->>'op'='delete');
    UPDATE linked_sources SET
      manifest = e.value->>'$.link.manifest', due = e.value->>'$.link.due', failed = 0, pending_index_rebuild = 0
      FROM json_each(NEW.data,'$.edits') AS e
      WHERE linked_sources.space_id = e.value->>'id' AND linked_sources.id = e.value->>'$.link.id';
    DELETE FROM spaces WHERE id IN (SELECT space_id FROM sync_envelopes WHERE tombstone);
    DELETE FROM sync_envelopes WHERE NOT tombstone AND space_id IN (SELECT space_id FROM sync_envelopes WHERE tombstone);
    DELETE FROM sync_blobs WHERE json_extract(NEW.data,'$.purge') AND hash NOT IN
      (SELECT value FROM sync_envelopes,json_each(body,'$.blob_hashes'));
    INSERT OR REPLACE INTO sync_cursor SELECT value->>'endpoint', value->>'cursor',
      (SELECT COALESCE(MAX(seq),0) FROM sync_envelopes) FROM json_each(NEW.data,'$.cursors');
  END`)
  if (version === 3) {
    const rows = await db.select<{body:string}>(`SELECT body FROM sync_envelopes WHERE space_id IN
      (SELECT space_id FROM sync_envelopes WHERE body->>'entity_kind'='documents' AND body->>'op'='delete')`)
    const prior:SyncEnvelope[] = rows.map(r => JSON.parse(r.body))
    const forgotten = removedEvents(prior, compactDocuments(prior))
    if (forgotten.length) {
      const [device] = await db.select<{hlc:string}>('SELECT hlc FROM sync_device')
      await write(db, {events:[],blobs:{}}, JSON.parse(device.hlc), [], [], forgotten)
    }
  }
  if (version === 3 || version === 4) {
    const affected = await db.select<{space_id:string}>(`SELECT DISTINCT space_id FROM attempts
      JOIN spaces ON spaces.id=attempts.space_id
      GROUP BY space_id, body->>'batch_token', body->>'question_id'
      HAVING COUNT(*)>1 OR (session->>'$.batch.submitted'=0 AND session->>'$.batch.batch_token'=body->>'batch_token')`)
    if (affected.length) await replaySpaces(db, repair, new Set(affected.map(row=>row.space_id)), [], {})
  }
}

function removedEvents(prior:SyncEnvelope[], retained:SyncEnvelope[]) {
  const ids = new Set(retained.map(e => e.event_id))
  return prior.filter(e => !ids.has(e.event_id)).map(e => e.event_id)
}

async function write(db: LocalVaultPort, batch: Archive, hlc: Clock, edits: Edit[], cursors: object[] = [], forgotten:string[] = []) {
  const purge = forgotten.length > 0 || batch.events.some(e => e.entity_kind === 'spaces' && e.op === 'delete')
  const data = { ...batch, hlc, edits, purge, cursors, forgotten }
  const files = purge || Object.keys(batch.blobs).length > 0
  const local = !files && !cursors.length && edits.length === 1 && !edits[0].replace && !edits[0].link
  const [event] = batch.events
  if (isTauri() && files) await invoke('commit_vault', {batch:data})
  else if (local && batch.events.length === 1 && event.entity_kind === 'session' && event.entity_id === 'batch' &&
           Object.values(edits[0].writes).every(rows => !Object.keys(rows).length))
    await db.execute('INSERT INTO batch_commit VALUES(?)', [JSON.stringify(data)])
  else if (local && batch.events.length && batch.events.every(event => event.entity_kind === 'strokes'))
    await db.execute('INSERT INTO stroke_commit VALUES(?)', [JSON.stringify(data)])
  else await db.execute('INSERT INTO sync_commit VALUES(?)', [JSON.stringify(data)])
  if (batch.events.length) changed()
}

export async function digest(bytes: BufferSource) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
}

export async function encode(file: Blob) {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  return url.slice(url.indexOf(',') + 1)
}

export async function readBlob(db: LocalVaultPort, hash: string) {
  if (isTauri()) return invoke<string>('read_blob', {hash})
  const [row] = await db.select<{data:string}>('SELECT data FROM sync_blobs WHERE hash=?',[hash])
  return row.data
}

export async function snapshot(db: LocalVaultPort): Promise<Archive> {
  const rows = await db.select<{ body: string }>('SELECT body FROM sync_envelopes ORDER BY seq')
  const blobs = await db.select<{ hash: string; data: string }>('SELECT hash,data FROM sync_blobs')
  if (isTauri()) for (const blob of blobs) blob.data = await readBlob(db, blob.hash)
  return { events: rows.map(r => JSON.parse(r.body)), blobs: Object.fromEntries(blobs.map(b => [b.hash,b.data])) }
}

type Change = Pick<SyncEnvelope, 'entity_kind' | 'entity_id' | 'payload' | 'blob_hashes'>

function facts(space: Workspace) {
  const result = new Map<string, Change>()
  function put(entity_kind: Change['entity_kind'], entity_id: string, payload: object, blob_hashes: string[] = []) {
    result.set(entity_kind + ':' + entity_id, {entity_kind, entity_id, payload: {...payload}, blob_hashes})
  }
  const { id, subject, chapter } = space
  put('spaces', id, {subject, chapter})
  const base = start({[subject]:[chapter]})
  for (const key of Object.keys(base) as (keyof typeof base)[]) {
    const value = space.session[key]
    if (JSON.stringify(value) !== JSON.stringify(base[key])) put('session', key, {value})
  }
  for (const { excluded_pages, ...doc } of space.documents) {
    put('documents', doc.id, doc, doc.source_hash ? [doc.source_hash] : [])
    for (const page of excluded_pages) put('excluded_pages', doc.id + ':' + page, {document_id:doc.id, page})
  }
  for (const { point: _, ...unit } of space.units) put('units', unit.id, unit, unit.figure_hashes)
  for (const { id, batches, corrections } of space.disputes) {
    if (corrections.length) put('disputes', id, {id, corrections})
    for (const batch of batches) put('disputes', id + ':' + batch, {id, batch})
  }
  for (const table of tables) {
    if (table === 'documents' || table === 'units' || table === 'disputes') continue
    for (const row of space[table]) put(table, row.id, row)
  }
  return result
}

type Source = { documentId: string; file: File; folder?: string }

export function editSpace(db: LocalVaultPort, space: Workspace, create = false, current?: {id:string;hlc:string}) {
  const { id, subject, chapter } = space
  const initial = create ? new Map<string, Change>() : structuredClone(facts(space))
  const prior = new Map(tables.map(table => [table, new Map<string,string>(
    create ? [] : space[table].map(row => [row.id, JSON.stringify(row)] as const))]))

  async function commit({ figures = {}, source, remove, link }: {
    figures?: Writes[string]; source?: Source; remove?: boolean; link?: LinkUpdate
  } = {}) {
    const device = current ?? (await db.select<{id:string;hlc:string}>('SELECT * FROM sync_device'))[0]
    let hlc: Clock = JSON.parse(device.hlc)
    const events: SyncEnvelope[] = []
    const blobs: Blobs = {}
    const edits: Edit[] = []
    function emit(change: Change, op: SyncEnvelope['op']) {
      hlc = tick(Date.now(), hlc)
      events.push({ event_id:crypto.randomUUID(), space_id:id, hlc, device_id:device.id, ...change, op })
    }
    if (remove) {
      emit({entity_kind:'spaces',entity_id:id,payload:{},blob_hashes:[]}, 'delete')
    } else {
      if (source) {
        const hash = await digest(await source.file.arrayBuffer())
        blobs[hash] = await encode(source.file)
        const doc = space.documents.find(d => d.id === source.documentId)!
        doc.source_hash = hash
        doc.source_mime = source.file.type
      }
      for (const [hash,url] of Object.entries(figures)) {
        if (url === null) continue
        const [header,data] = url.split(',')
        blobs[hash] = data
        emit({entity_kind:'figures',entity_id:hash,payload:{mime:header.slice(5,-7)},blob_hashes:[hash]}, 'put')
      }
      for (const [key, change] of facts(space)) {
        if (JSON.stringify(change) !== JSON.stringify(initial.get(key))) emit(change, 'put')
        initial.delete(key)
      }
      for (const {entity_kind,entity_id} of initial.values()) emit({entity_kind,entity_id,payload:{},blob_hashes:[]}, 'delete')
      const writes: Writes = {figures}
      for (const table of tables) {
        const changes: Writes[string] = {}
        const before = prior.get(table)!
        for (const row of space[table]) {
          const value = JSON.stringify(row)
          if (value !== before.get(row.id)) changes[row.id] = value
          before.delete(row.id)
        }
        for (const key of before.keys()) changes[key] = null
        if (Object.keys(changes).length) writes[table] = changes
      }
      const folder = source?.folder ? { id: source.documentId, path: source.folder } : undefined
      edits.push({id,subject,chapter,session:JSON.stringify(space.session),writes,link,folder})
    }
    let forgotten:string[] = []
    if (events.some(e => e.entity_kind === 'documents' && e.op === 'delete')) {
      const rows = await db.select<{body:string}>('SELECT body FROM sync_envelopes WHERE space_id=?',[id])
      const prior:SyncEnvelope[] = rows.map(r => JSON.parse(r.body))
      forgotten = removedEvents(prior, compactDocuments([...prior,...events]))
    }
    await write(db, {events,blobs}, hlc, edits, [], forgotten)
  }
  return {space, commit}
}

export function decode(base64: string) {
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0))
}

type Repair = (space: Workspace, revision: string) => void
type Cursor = {endpoint: string; cursor: number}

export async function mergeArchive(db: LocalVaultPort, incoming: Archive, repair: Repair, cursor?: Cursor) {
  const { events, blobs } = incoming
  const hashes = new Set(events.flatMap(e => e.blob_hashes))
  for (const [hash,base64] of Object.entries(blobs)) {
    if (!hashes.has(hash) || await digest(decode(base64).buffer) !== hash) throw new Error('SHA-256 mismatch')
  }
  const stored = await db.select<{ hash: string }>('SELECT hash FROM sync_blobs')
  const present = new Set(stored.map(b => b.hash))
  for (const hash of hashes) if (!present.has(hash) && !Object.hasOwn(blobs,hash)) throw new Error('Missing blob')
  const pending = mergeSync(events)
  await replaySpaces(db, repair, new Set(pending.map(e=>e.space_id)), pending, blobs, cursor)
}

async function replaySpaces(db: LocalVaultPort, repair: Repair, ids:Set<string>, pending:SyncEnvelope[], blobs:Blobs, cursor?: Cursor) {
  const [device] = await db.select<{hlc:string}>('SELECT hlc FROM sync_device')
  let hlc: Clock = JSON.parse(device.hlc)
  const changes: SyncEnvelope[] = []
  const edits: Edit[] = []
  const deleted: string[] = []
  const forgotten:string[] = []
  const projected: { space: Workspace; mime: Map<string,unknown> }[] = []
  for (const id of ids) {
    const rows = await db.select<{body:string}>('SELECT body FROM sync_envelopes WHERE space_id=?',[id])
    const local: SyncEnvelope[] = rows.map(r => JSON.parse(r.body))
    const known = new Set(local.map(e => e.event_id))
    const union = compactDocuments(mergeSync([...local,...pending.filter(e => e.space_id === id)]))
    const added = union.filter(e => !known.has(e.event_id))
    if (pending.length && !added.length) continue
    forgotten.push(...removedEvents(local, union))
    const remote = union.at(-1)!.hlc
    if (remote[0] > hlc[0] || (remote[0] === hlc[0] && remote[1] > hlc[1])) hlc = remote
    const space = project(union)
    if (!space) {
      changes.push(...added.filter(e => e.entity_kind === 'spaces' && e.op === 'delete'))
      deleted.push(id)
      continue
    }
    changes.push(...added)
    repair(space, union.at(-1)!.event_id)
    const mime = new Map(union.filter(e => e.entity_kind === 'figures').map(e => [e.entity_id,e.payload.mime]))
    projected.push({space,mime})
  }
  // Validate every merged space before removing any external index entries.
  for (const {space,mime} of projected) {
    const {id} = space
    const [previous] = await db.select<{session:string}>('SELECT session FROM spaces WHERE id=?',[id])
    if (previous) {
      space.session.index = JSON.parse(previous.session).index
      const old = await db.select<{body:string}>('SELECT body FROM units WHERE space_id=?',[id])
      const units: Workspace['units'] = old.map(r => JSON.parse(r.body))
      const fresh = new Map(space.units.map(u => [u.id,u]))
      const stale = units.filter(u => fresh.get(u.id)?.text !== u.text)
      for (const doc of new Set(stale.map(u => u.document_id))) await purgeDocument({...space,units:stale},doc)
      for (const u of units) {
        const next = fresh.get(u.id)
        if (next?.text === u.text) next.point = u.point
      }
    }
    if (!space.session.index || (space.session.index.active.provider === 'local' &&
        space.session.index.active.backend === 'sqlite')) {
      for (const doc of space.documents) await indexDocument(db,space,{},doc.id)
    }
    const figures: Writes[string] = {}
    for (const hash of new Set(space.units.flatMap(u => u.figure_hashes))) {
      const data = blobs[hash] ?? await readBlob(db, hash)
      if (!mime.has(hash)) throw new Error('Missing image type')
      figures[hash] = 'data:' + mime.get(hash) + ';base64,' + data
    }
    const writes: Writes = {figures}
    for (const table of tables) writes[table] = Object.fromEntries(space[table].map(row => [row.id,JSON.stringify(row)]))
    edits.push({id,subject:space.subject,chapter:space.chapter,session:JSON.stringify(space.session),writes,replace:true})
  }
  for (const id of deleted) {
    await purgeSlots(db,id,true)
    await forgetFolder(id)
  }
  const needed = new Set(changes.flatMap(e => e.blob_hashes))
  const additions = Object.fromEntries(Object.entries(blobs).filter(([key]) => needed.has(key)))
  await write(db,{events:changes,blobs:additions},hlc,edits,cursor ? [cursor] : [],forgotten)
  for (const id of deleted) revoke(id)
}

export async function clearMemory(db:LocalVaultPort, space?:string) {
  const [device] = await db.select<{id:string;hlc:string}>('SELECT * FROM sync_device')
  let hlc:Clock = JSON.parse(device.hlc)
  const ids = await db.select<{id:string}>(space === undefined ? 'SELECT id FROM spaces' : 'SELECT id FROM spaces WHERE id=?',
    space === undefined ? [] : [space])
  if (space !== undefined && !ids.length) throw new Error('学习空间不存在')
  const events = ids.map(({id}):SyncEnvelope => ({
    event_id:crypto.randomUUID(), space_id:id, hlc:hlc = tick(Date.now(),hlc), device_id:device.id,
    entity_kind:'memory', entity_id:'*', op:'delete', payload:{}, blob_hashes:[],
  }))
  const old = await db.select<{event_id:string}>(`SELECT event_id FROM sync_envelopes
    WHERE space_id IN (SELECT value->>'id' FROM json_each(?)) AND body->>'entity_kind'='memory'`,[JSON.stringify(ids)])
  await write(db,{events,blobs:{}},hlc,[],[],old.map(e=>e.event_id))
}

export type Hub = {endpoint:string; token:string}
type Delta = {cursor:number; events:SyncEnvelope[]}

export type SyncTransportPort<Config> = (db: LocalVaultPort, config:Config, repair: Repair) =>
  Promise<{sent:number;received:number}>

export const fastApiSync: SyncTransportPort<Hub> = async (db, {endpoint,token}, repair) => {
  const base = endpoint + '/api/sync/'
  async function request(path:string, method:string, body?: BodyInit) {
    const headers = new Headers()
    if (token) headers.set('Authorization','Bearer ' + token)
    if (method === 'POST') headers.set('Content-Type','application/json')
    const response = await fetch(base + path, {method,headers,body,redirect:'error',credentials:'omit',
      cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(60000)})
    if (!response.ok) throw new Error('Sync HTTP ' + response.status)
    return response
  }

  const [checkpoint] = await db.select<{cursor:number;seq:number}>('SELECT * FROM sync_cursor WHERE endpoint=?',[endpoint])
  const rows = await db.select<{body:string}>('SELECT body FROM sync_envelopes WHERE seq>? ORDER BY seq',[checkpoint?.seq ?? 0])
  const local: SyncEnvelope[] = rows.map(row => JSON.parse(row.body))
  const pull = await request('pull','POST',JSON.stringify({
    cursor:checkpoint?.cursor ?? 0, pending:local.map(e => e.event_id), hashes:[...new Set(local.flatMap(e => e.blob_hashes))],
  }))
  const result: Delta & {missing:string[];missing_blobs:string[]} = await pull.json()
  const deleted = new Set(result.events.filter(e => e.entity_kind === 'spaces' && e.op === 'delete').map(e => e.space_id))
  const missing = new Set(result.missing)
  const pending = mergeSync([...local,...result.events])
  const scopes = pending.filter(e => e.entity_kind === 'documents' && e.op === 'delete').map(e => e.space_id)
  const prior = scopes.length ? await db.select<{body:string}>(`SELECT body FROM sync_envelopes
    WHERE seq<=? AND space_id IN (SELECT value FROM json_each(?))`, [checkpoint?.seq ?? 0, JSON.stringify(scopes)]) : []
  const history:SyncEnvelope[] = prior.map(r => JSON.parse(r.body))
  const outgoing = compactDocuments([...history,...pending]).filter(e => missing.has(e.event_id) && !deleted.has(e.space_id))
  const hashes = new Set(outgoing.flatMap(e => e.blob_hashes))
  for (const hash of result.missing_blobs) {
    if (!hashes.has(hash)) continue
    await request('blobs/'+hash,'PUT',decode(await readBlob(db, hash)))
  }
  let {cursor,events} = result
  if (outgoing.length) {
    const response = await request('push','POST',JSON.stringify({cursor,events:outgoing}))
    const pushed: Delta = await response.json()
    events = events.concat(pushed.events)
    cursor = pushed.cursor
  }
  if (!Number.isSafeInteger(cursor) || cursor < (checkpoint?.cursor ?? 0)) throw new Error('Invalid sync cursor')
  for (const event of [...local,...events]) {
    if (event.entity_kind === 'spaces' && event.op === 'delete') deleted.add(event.space_id)
  }
  const received = new Set(events.map(e => e.event_id))
  const incoming = compactDocuments(mergeSync([...history,...local,...events])).filter(e =>
    received.has(e.event_id) && (!deleted.has(e.space_id) || e.entity_kind === 'spaces' && e.op === 'delete'))
  const present = new Set((await db.select<{hash:string}>('SELECT hash FROM sync_blobs')).map(b => b.hash))
  const blobs: Blobs = {}
  for (const hash of new Set(incoming.flatMap(e => e.blob_hashes))) {
    if (!present.has(hash)) blobs[hash] = await encode(await (await request('blobs/'+hash,'GET')).blob())
  }
  await mergeArchive(db,{events:incoming,blobs},repair,{endpoint,cursor})
  return {sent:outgoing.length,received:incoming.length}
}
