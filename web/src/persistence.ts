import type { Translate } from './language'

const recovery = {
  file_access_unsupported: [
    '此浏览器无法读取原资料库。请更新原浏览器，使用原来的配置和网址重试。请勿清除网站数据。',
    'This browser cannot read the existing vault. Update the original browser and retry with the same profile and site address. Do not clear site data.',
  ],
  multiple_databases: [
    '发现多个资料库。请分别备份各库、日志和附件，确认原位置只保留目标库后重试。',
    'Multiple databases found. Back up each database with its journals and attachments. Retry with only the intended database in place.',
  ],
  missing_database: [
    '发现附件，但未找到资料库。请保留附件，恢复与它们配套的资料库后重试。',
    'The database is missing. Keep the existing attachments and restore their matching database before retrying.',
  ],
  mismatched_attachments: [
    '附件与资料库不匹配。请先备份现有资料库和附件，再从同一份备份恢复两者。',
    'Attachments do not match the database. Back up both before restoring a matching pair from the same backup.',
  ],
  unavailable: [
    '请保留本机数据，检查存储权限和剩余空间后重试。',
    'Keep your local data. Check storage permissions and free space, then retry.',
  ],
} as const

export class VaultError extends Error {
  constructor(readonly code: keyof typeof recovery) {
    super(code)
  }

  static fromCode(code: unknown) {
    return new VaultError(typeof code === 'string' && Object.hasOwn(recovery, code)
      ? code as keyof typeof recovery : 'unavailable')
  }
}

export function vaultRecovery(error: unknown, t: Translate) {
  const [zh, en] = recovery[error instanceof VaultError ? error.code : 'unavailable']
  return t(zh, en)
}

// Older WebViews cannot list databases. Abort first creation to leave no empty database behind.
function hasDatabase(name: string) {
  return new Promise<boolean>((resolve,reject) => {
    const request = indexedDB.open(name)
    request.onupgradeneeded = () => {
      request.transaction!.abort()
      resolve(false)
    }
    request.onsuccess = () => { request.result.close(); resolve(true) }
    request.onerror = () => reject(request.error)
  })
}

// Use the original database in place so committed writes and recovery journals stay together.
export async function databaseName(suffix: '' | '.db', directory?: FileSystemDirectoryHandle) {
  const current = 'verafolio' + suffix
  const previous = 'openmind' + suffix
  const names = [previous, current]
  const databases = 'databases' in indexedDB
    ? (await indexedDB.databases()).map(entry => entry.name)
    : await Promise.all(names.map(async name => await hasDatabase(name) ? name : undefined))
  const existing = names.filter(name => databases.includes(name))
  if (directory) {
    for (const name of names) {
      try {
        await directory.getFileHandle(name)
        existing.push(name)
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      }
    }
  }
  if (existing.length > 1) throw new VaultError('multiple_databases')
  const name = existing.length ? existing[0] : current
  return { name, useIDB: databases.includes(name), storedFile: existing.length === 1 && !databases.includes(name) }
}

export function preferenceKey(key: string) {
  const current = 'verafolio:' + key
  const previous = 'openmind:' + key
  return localStorage.getItem(current) === null && localStorage.getItem(previous) !== null ? previous : current
}

export function sharedGoal() {
  if (localStorage.getItem(preferenceKey('shareGoal')) !== 'true') return ''
  const goal = localStorage.getItem(preferenceKey('goal'))
  return goal ? goal.trim().slice(0,160) : ''
}
