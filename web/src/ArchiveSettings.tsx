import { Archive, FileUp } from 'lucide-react'
import { useMutation } from '@tanstack/react-query'
import type { Space } from './api'
import { useLanguage } from './language'
import { saveFile } from './saveFile'
import { returnAfterSync } from './syncStatus'
import { useRef, useState } from 'react'

export function ArchiveSettings({catalog}: {catalog:Space[]}) {
  const {t} = useLanguage()
  const [ids,setIds] = useState<string[]>([])
  const picker = useRef<HTMLInputElement>(null)
  const transfer = useMutation({
    networkMode:'always',
    gcTime:0,
    mutationFn: async (input?: {file:File;confirmed:string[]}) => {
      const {localRequest} = await import('./localVault')
      if (!input) {
        const bytes = await localRequest<Uint8Array<ArrayBuffer>>('/archive','GET',ids)
        await saveFile('workspace.verafolio.zip',bytes,'application/zip')
        return
      }
      const confirmed = await localRequest<string[]>('/archive','POST',input)
      if (confirmed.length) return {file:input.file,confirmed}
      await returnAfterSync()
    },
  })
  const collision = transfer.data
  return <details name="settings-sync" className="om-connection">
    <summary><Archive aria-hidden/>{t('离线归档','Offline archive')}</summary>
    <fieldset disabled={transfer.isPending} className="om-transfer">
      <p>{t('归档包含原文件和学习历史，不含设置和密钥。归档文件（.verafolio.zip）未加密，解压后上限为 256 MB。',
        'Archives include originals and study history. Settings and credentials stay local. The .verafolio.zip file is unencrypted, up to 256 MB expanded.')}</p>
      {catalog.map(({id,subject,chapter}) =>
        <label key={id}><input type="checkbox" checked={ids.includes(id)}
          onChange={e => setIds(e.target.checked ? [...ids,id] : ids.filter(key => key !== id))} />
          {subject} · {chapter}</label>)}
      <div className="flex gap-2 flex-wrap">
        {!!catalog.length && <button type="button" className="om-settings-submit" disabled={!ids.length} onClick={() => transfer.mutate(undefined)}>
          {t('导出所选空间','Export selected spaces')}</button>}
        <button type="button" onClick={() => picker.current!.click()}><FileUp aria-hidden/>{t('导入归档','Import archive')}</button>
      </div>
      <input ref={picker} type="file" hidden aria-label={t('导入归档','Import archive')} accept=".zip,application/zip" onChange={e => {
        const file = e.target.files![0]
        if (file) transfer.mutate({file,confirmed:[]})
        e.target.value = ''
      }}/>
      {collision && <>
        <p role="status">{t('以下空间已存在。合并将按时间重放两端历史，包括资料删除操作。',
          'These spaces exist. Merging replays both histories in order, including file deletions.')}
          {catalog.filter(s => collision.confirmed.includes(s.id)).map(s => s.subject+' · '+s.chapter).join(', ')}</p>
        <div className="flex gap-2 flex-wrap">
          <button type="button" onClick={() => transfer.reset()}>{t('取消导入','Cancel import')}</button>
          <button type="button" className="om-settings-submit" onClick={() => transfer.mutate(collision)}>{t('确认合并','Confirm merge')}</button>
        </div>
      </>}
      {transfer.isPending && <p role="status">{t('正在校验归档…','Verifying archive…')}</p>}
      {transfer.isError && <p role="alert">{t('归档处理失败。请检查文件完整性、大小和存储权限。此设备已删除的空间无法恢复。',
        'Archive failed. Check integrity, size and storage access. Spaces deleted on this device cannot be restored.')}</p>}
    </fieldset>
  </details>
}
