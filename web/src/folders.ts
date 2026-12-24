import { isTauri, invoke } from '@tauri-apps/api/core'
import type { LocalVaultPort } from './sqlite'

export const windowsDesktop = isTauri() && navigator.userAgent.includes('Windows')

export async function forgetFolder(space: string) {
  if (windowsDesktop) await invoke('folder_link', { space, action: 'forget' })
}

export async function readLinkedFile(space: string, link: FolderLink) {
  const data = await invoke<ArrayBuffer>('folder_file', { space, path: link.path }).catch(() => {
    throw new Error('文件不可用，请刷新目录。')
  })
  return new File([data], link.path.split('/').at(-1)!)
}

export type FolderEntry = { path: string; hash: string }
export type FolderLink = FolderEntry & { id: string }
export type FolderPlan = { changes: FolderLink[]; removed: string[] }

export const materialFormats = ['PDF', 'DOCX', 'PPTX', 'XLSX', 'TXT', 'MD', 'EPUB', 'XMind', 'MM', 'OPML', 'PNG', 'JPG', 'JPEG', 'WebP']
const extensions = new Set(materialFormats.map(format => '.' + format.toLowerCase()))
export const materialAccept = [...extensions].join(',')

export function isMaterialPath(path: string) {
  return !path.split('/').some(p => !p || p.startsWith('.') || p.startsWith('~$')) &&
    extensions.has(path.slice(path.lastIndexOf('.')).toLowerCase())
}

export async function planFolder(db: LocalVaultPort, space: string, entries: FolderEntry[]): Promise<FolderPlan> {
  const rows = await db.select<{ path: string; id: string; hash: string | null }>(
    `SELECT path, f.id, json_extract(d.body,'$.source_hash') AS hash FROM folder_sources f
      LEFT JOIN documents d ON f.space_id=d.space_id AND f.id=d.id WHERE f.space_id=?`, [space])
  const previous = new Map(rows.map(r => [r.path, r]))
  const seen = new Set<string>()
  const changes: FolderLink[] = []
  for (const { path, hash } of entries) {
    if (!isMaterialPath(path)) continue
    if (seen.has(path) || !/^[a-f0-9]{64}$/.test(hash) || /[:\\\0]/.test(path))
      throw new Error('目录清单无效，请重新扫描。')
    seen.add(path)
    const prior = previous.get(path)
    // Deleted document IDs have permanent tombstones on other devices.
    if (!prior?.hash) {
      const id = crypto.randomUUID()
      await db.execute('INSERT OR REPLACE INTO folder_sources VALUES(?,?,?)', [space, path, id])
      changes.push({ path, hash, id })
    } else if (prior.hash !== hash) changes.push({ path, hash, id: prior.id })
  }
  return { changes, removed: rows.filter(row => row.hash && !seen.has(row.path)).map(row => row.id) }
}
