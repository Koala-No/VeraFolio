import { useMutation, useQuery } from '@tanstack/react-query'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, RefreshCw, Unlink } from 'lucide-react'
import { request, type SourceDocument } from './api'
import { useLanguage } from './language'
import type { FolderLink, FolderPlan } from './folders'

export function LinkedFolder({ space, documents, enqueue, refresh }: {
  space: string; documents: SourceDocument[]; enqueue: (files: FolderLink[]) => void; refresh: () => Promise<void>
}) {
  const { t } = useLanguage()
  const path = '/' + space + '/folder'
  const status = useQuery({
    queryKey: ['folder', space], queryFn: () => invoke<string | null>('folder_link', { space, action: 'status' }),
  })
  const scan = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: async (action: 'pick' | 'refresh' | 'forget') => {
      if (action !== 'refresh') {
        const folder = await invoke<string | null>('folder_link', { space, action })
        if (action === 'forget') await request(path, 'DELETE')
        await status.refetch()
        if (!folder) return null
      }
      const files = await invoke<[string, string][]>('folder_scan', { space })
      return request<FolderPlan>(path, 'POST', { entries: files.map(([path, hash]) => ({ path, hash })) })
    },
  })
  const apply = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: async ({ changes, removed }: FolderPlan) => {
      for (const id of removed) await request('/' + space + '/documents/' + id, 'DELETE')
      enqueue(changes)
    },
    onSettled: async () => { scan.reset(); await refresh() },
  })
  const plan = scan.data
  return <fieldset className="linked-folder" disabled={status.isPending || scan.isPending || apply.isPending}>
    {status.data ? <>
      <p>{status.data}</p>
      <div className="folder-actions">
        <button onClick={() => scan.mutate('refresh')}><RefreshCw aria-hidden />{t('刷新目录', 'Refresh folder')}</button>
        <button onClick={() => scan.mutate('forget')}><Unlink aria-hidden />{t('取消关联并保留资料', 'Unlink and keep sources')}</button>
      </div>
    </> : <button onClick={() => scan.mutate('pick')}><FolderOpen aria-hidden />{t('关联本机目录', 'Link local folder')}</button>}
    {scan.isPending && <p role="status">{t('正在核对文件…', 'Checking files…')}</p>}
    {plan && (plan.changes.length + plan.removed.length ? <>
      <p>{t('刷新将替换已修改的资料，并移除已从目录删除的资料及相关试题。本机文件保持不变。',
        'Refresh replaces edited sources and removes missing sources and their questions. Files on disk stay unchanged.')}</p>
      <ul className="max-h-48 overflow-auto wrap-anywhere">
        {plan.changes.map(link => <li key={link.id}>{t('导入 ', 'Import ')}{link.path}</li>)}
        {documents.filter(doc => plan.removed.includes(doc.id)).map(doc =>
          <li key={doc.id}>{t('移除 ', 'Remove ')}{doc.name}</li>)}
      </ul>
      <div className="folder-actions">
        <button onClick={() => scan.reset()}>{t('取消', 'Cancel')}</button>
        <button className="primary" onClick={() => apply.mutate(plan)}>{t('确认同步', 'Confirm refresh')}</button>
      </div>
    </> : <p role="status">{t('目录没有变化。', 'No changes.')}</p>)}
    {(status.error || scan.error || apply.error) &&
      <p role="alert">{t('无法同步，请检查目录权限后刷新。', 'Check folder access and refresh again.')}</p>}
  </fieldset>
}
