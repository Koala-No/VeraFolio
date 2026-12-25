import { databaseName, VaultError } from './persistence'
import { Factory } from 'wa-sqlite'
import SQLiteModule from 'wa-sqlite/dist/wa-sqlite-async.mjs'
import wasm from 'wa-sqlite/dist/wa-sqlite-async.wasm?url'
import { OriginPrivateFileSystemVFS } from 'wa-sqlite/src/examples/OriginPrivateFileSystemVFS.js'
import { IDBBatchAtomicVFS } from 'wa-sqlite/src/examples/IDBBatchAtomicVFS.js'

async function open() {
  const sqlite = Factory(await SQLiteModule({ locateFile: () => wasm }))
  const directory = 'getDirectory' in navigator.storage ? await navigator.storage.getDirectory() : undefined
  const { name, useIDB: storedInIDB, storedFile } = await databaseName('.db', directory)
  const useIDB = storedInIDB || !directory || !('createSyncAccessHandle' in FileSystemFileHandle.prototype)
  if (storedFile && useIDB) throw new VaultError('file_access_unsupported')
  const vfs = useIDB ? new IDBBatchAtomicVFS(name, { durability: 'strict' }) : new OriginPrivateFileSystemVFS()
  sqlite.vfs_register(vfs, true)
  return { sqlite, name, useIDB, storedFile }
}

let engine: ReturnType<typeof open> | undefined
type Query = { select: boolean; sql: string; args?: (string | number)[] }
let next: ((query?: Query) => void) | undefined

// Another tab can request the file immediately, even during a pause between strokes.
const handoff = new BroadcastChannel('verafolio:connection')
handoff.onmessage = () => next?.()

// Reuse OPFS handles for bursts of input. Each statement still commits before its caller resumes.
async function serve(first:Query) {
  const { sqlite, name, useIDB, storedFile } = await (engine ??= open())
  const db = await sqlite.open_v2(name)
  try {
    await sqlite.run(db, 'PRAGMA foreign_keys=ON')
    if (!useIDB) {
      // Fewer OPFS writes per import. Leave existing databases and their journals in place.
      if (!storedFile) await sqlite.run(db, 'PRAGMA page_size=32768')
      await sqlite.run(db, 'PRAGMA locking_mode=EXCLUSIVE')
      // Our connection lock supplies the single-writer access needed for WAL without shared memory.
      await sqlite.run(db, 'PRAGMA journal_mode=WAL')
      await sqlite.run(db, 'PRAGMA synchronous=FULL')
    }
    let query:Query | undefined = first
    while (query) {
      if (query.select) {
        const { rows, columns } = await sqlite.execWithParams(db, query.sql, query.args)
        const result = rows.map(row => Object.fromEntries(columns.map((column, i) => [column, row[i]])))
        self.postMessage({ result })
      } else {
        await sqlite.run(db, query.sql, query.args)
        self.postMessage({ result:sqlite.changes(db) })
      }
      query = await new Promise<Query | undefined>(resolve => {
        const idle = setTimeout(resolve, 60000)
        next = input => { clearTimeout(idle); resolve(input) }
      })
      next = undefined
    }
  } finally {
    await sqlite.close(db)
  }
}

self.onmessage = event => {
  if (next) next(event.data)
  else {
    handoff.postMessage('release')
    navigator.locks.request('verafolio:connection', () => serve(event.data))
      .catch(error => self.postMessage({ error: error instanceof VaultError ? error.code : 'unavailable' }))
  }
}
