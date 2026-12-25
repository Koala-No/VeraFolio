import { databaseName, VaultError } from './persistence'
import type { Workbench } from './api'

type LocalDraft = { space: Workbench; pending: boolean }

const unsaved = new Map<string, string | LocalDraft>()

function memoryKey(id: string, batch: string) {
  return JSON.stringify([server, id, batch])
}

export function unsavedSheet(id: string, batch: string) {
  const value = unsaved.get(memoryKey(id, batch))
  return typeof value === 'object' ? value.space.draft : undefined
}

const profile = databaseName('')

export async function transaction<T>(
  store: 'drafts' | 'settings',
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const { name } = await profile
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 2)
    open.onupgradeneeded = (event) => {
      if (!event.oldVersion) open.result.createObjectStore('drafts')
      open.result.createObjectStore('settings')
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(store, mode)
      const read = run(tx.objectStore(store))
      tx.oncomplete = () => resolve(read?.result)
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  })
}

export const webOrigin = location.hostname === 'tauri.localhost' || location.protocol === 'tauri:'
  ? ''
  : location.origin
const saved = await transaction<string>('settings', 'readonly', (store) => store.get('server'))
  .then(address => ({ address: address ?? '', issue: undefined }), (error: unknown) => {
    if (error instanceof VaultError || error instanceof DOMException) return { address: '', issue: error }
    throw error
  })
export const storageUnavailable = !!saved.issue
export const profileConflict = saved.issue instanceof VaultError && saved.issue.code === 'multiple_databases'
export let server = saved.address
const sessionPrefix = storageUnavailable ? '' : (await profile).name + ':'
let temporaryToken = ''

// Keep independent tabs' unfinished questions separate, including when storage is blocked.
const chatDrafts = new Map<string, { text: string }>()

export function chatDraft(kind: 'home' | 'chat' | 'space', id?: string) {
  const key = sessionPrefix + 'chat-draft:' + JSON.stringify([server, kind, id])
  function read() {
    const cached = chatDrafts.get(key)
    if (cached) return cached.text
    try {
      return sessionStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  }
  function save(text: string) {
    const revision = { text }
    chatDrafts.set(key, revision)
    try {
      if (text) sessionStorage.setItem(key, text)
      else sessionStorage.removeItem(key)
      if (!text) chatDrafts.delete(key)
    } catch {
      // The memory copy still survives route changes.
    }
    return revision
  }
  function sending(text: string) {
    const revision = save(text)
    return () => {
      if (chatDrafts.get(key) === revision) save('')
    }
  }
  return { read, save, sending }
}

export function tokenForServer() {
  if (storageUnavailable) return temporaryToken
  try {
    return sessionStorage.getItem(sessionPrefix + server) ?? ''
  } catch {
    return ''
  }
}

export async function saveConnection(address: string, token: string) {
  // Only set a temporary connection before any workspace has been opened.
  if (!server && storageUnavailable) {
    server = address
    temporaryToken = token
    return
  }
  await transaction('settings', 'readwrite', (store) => store.put(address, 'server'))
  sessionStorage.removeItem(sessionPrefix + server)
  if (token) sessionStorage.setItem(sessionPrefix + address, token)
  if (address === server) location.reload()
  else location.replace(import.meta.env.BASE_URL)
}

function draft<T>(key: IDBValidKey, value?: T | null) {
  return transaction<T>('drafts', value === undefined ? 'readonly' : 'readwrite', (store) => {
    if (value === undefined) return store.get(key)
    if (value === null) store.delete(key)
    else store.put(value, key)
  })
}

export async function localDraft(id: string, value?: LocalDraft | null) {
  if (!server) return
  // Same-origin drafts from before connection settings were keyed by Space ID alone.
  const key = value?.space.draft && memoryKey(id, value.space.draft.batch_token)
  if (key && value?.pending) unsaved.set(key, value)
  const result = await draft(server === webOrigin ? id : [server, id], value)
  if (key && unsaved.get(key) === value) unsaved.delete(key)
  return result
}

export function localReview(id: string, value?: Workbench | null) {
  if (!server) return Promise.resolve(undefined)
  const key = [server, id, tokenForServer() ? 'private-review' : 'review']
  if (value === undefined) return draft<Workbench>(key)
  // Leave unrelated reading pages on the server.
  return draft(key, value && (value.result || value.practice) ? { ...value, cards: [] } : null)
}

export async function retainQuestions(id: string, token: string, quiz: Workbench['paused_quiz']) {
  const key = memoryKey(id, token)
  const memory = unsaved.get(key)
  const local = typeof memory === 'object' ? memory : await localDraft(id)
  const sheet = local?.space.draft
  if (!local || sheet?.batch_token !== token) return
  const { space } = local
  const keep = (qid: string) => !!quiz?.pages[qid]
  const questions = space.questions.filter(q => keep(q.id))
  if (questions.length === space.questions.length && token === quiz?.batch_token) return
  unsaved.delete(key)
  if (!quiz || !questions.length) return localDraft(id, null)
  const entries = sheet.sheet.split(/\r\n|[,，\r\n]/)
  const retained = entries.filter((_, i) => !space.questions[i] || keep(space.questions[i].id))
  const draft = { batch_token: quiz.batch_token, sheet: retained.join(','), revision: 0 }
  const doubts = Object.fromEntries(Object.entries(space.doubts).filter(([qid]) => keep(qid)))
  const assistance = Object.fromEntries(Object.entries(space.assistance).filter(([qid]) => keep(qid)))
  return localDraft(id, { ...local, space: { ...space, draft, questions, doubts, assistance } })
}

export async function practiceSelection(id: string, batch: string, value?: string | null) {
  if (!server) return
  const key = memoryKey(id, batch)
  const local = unsaved.get(key)
  if (value === undefined && typeof local === 'string') return { sheet: local, local: false }
  if (value === null) unsaved.delete(key)
  else if (value !== undefined) unsaved.set(key, value)
  const result = await draft([server, id, batch], value)
  if (value !== undefined && unsaved.get(key) === value) unsaved.delete(key)
  if (value === undefined && result) return { sheet: result, local: true }
}

export function removeDrafts(matches: (id: string) => boolean) {
  if (!server) return Promise.resolve()
  for (const key of unsaved.keys()) {
    const [owner, id] = JSON.parse(key)
    if (owner === server && matches(id)) unsaved.delete(key)
  }
  return transaction('drafts', 'readwrite', (store) => {
    const keys = store.getAllKeys()
    keys.onsuccess = () => {
      for (const key of keys.result) {
        const [owner, id] = Array.isArray(key) ? key : [webOrigin, key]
        if (owner === server && matches(String(id))) store.delete(key)
      }
    }
  })
}
