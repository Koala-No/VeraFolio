import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, FileArchive, FolderOpen } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { request, type Workbench } from '../api'
import { fileLabel } from '../filePrivacy'
import { useLanguage } from '../language'
import { server } from '../storage'
import { digest } from '../study'
import { packs, type View } from './domain'
import { Practice } from './Drills'
import { BankTree } from './BankTree'
import { importBank, type BankItem, type LocalBank, type Position } from './examBank'
import { samples } from './exercises'

class DuplicateCardPath extends Error {}

async function readFiles(input: File | File[], space:Workbench, subject:string, progress:(count:number,total:number) => void) {
  const files = new Map<string, File>()
  if (Array.isArray(input)) {
    for (const file of input) {
      const path = file.webkitRelativePath || file.name
      if (files.has(path)) throw new DuplicateCardPath()
      files.set(path, file)
    }
  } else {
    const { Archive } = await import('../parseDocument')
    const archive = new Archive(new Uint8Array(await input.arrayBuffer()))
    for (const [name, bytes] of Object.entries(archive.files)) {
      const path = name.replaceAll('\\','/')
      if (files.has(path)) throw new DuplicateCardPath()
      if (!path.endsWith('/') && !path.split('/').includes('..')) files.set(path, new File([bytes], path))
    }
  }
  const {items, skipped} = await importBank(files, progress, subject)
  const {encode} = await import('../syncVault')
  const images: LocalBank['images'] = {}
  for (const path of new Set(items.flatMap(q => q.assets))) {
    const type = path.split('.').at(-1)!.toLowerCase().replace(/^jpg$/, 'jpeg')
    images[path] = 'data:image/' + type + ';base64,' + await encode(files.get(path)!)
  }
  const wrapper = /^(?:DeepTutor|Obsidian)-v2\//.exec(items[0].path)?.[0]
  const prefix = wrapper && items.every(q => q.path.startsWith(wrapper)) ? wrapper.length : 0
  const existing = new Set(await request<string[]>('/' + space.id + '/drills/keys'))
  // Earlier banks keyed cards by just the final directory and filename. Never guess between matching cards.
  const candidates = new Map<string,number>()
  const keys = existing.size ? await Promise.all(items.map(async q => {
    const path = q.path.split('/')
    const suffix = await digest([space.domain.pack,q.subject,path.slice(-2),q.stem,q.material])
    candidates.set(suffix,(candidates.get(suffix) ?? 0)+1)
    return suffix
  })) : null
  const cards = await Promise.all(items.map(async (q,i) => {
    const path = q.path.slice(prefix)
    // A string path cannot collide with the old two-part array, even in a shallow bank.
    const id = await digest([space.domain.pack,q.subject,path,q.stem,q.material])
    const legacy = keys?.[i]
    return {...q, id:legacy && candidates.get(legacy) === 1 && existing.has(legacy) && !existing.has(id) ? legacy : id}
  }))
  return {items:cards, skipped, images}
}

function start(view: View, items: BankItem[]): Position {
  const module = view.modules?.find(([name]) => items.some(
    q => q.subject === view.subject && q.module.startsWith(name.slice(0,2)))) ?? view.modules?.[0]
  return {subject:view.subject, module:module?.[0], index:0}
}

export function Bank({space, coverage, ref}: {space:Workbench; coverage:ReactNode; ref:React.Ref<HTMLInputElement>}) {
  const {t} = useLanguage()
  const client = useQueryClient()
  const pack = packs.get(space.domain.pack)!
  const chapter = samples.get(space.domain.pack)
  const path = '/' + space.id + '/exam-bank/' + space.domain.pack
  const queryKey = ['exam-bank',path]
  const [progress, update] = useState('')
  const empty: LocalBank = {items:[], skipped:[], images:{}, cursor:start(pack.views[0],[])}
  const loaded = useQuery({queryKey, enabled:!server, gcTime:0, staleTime:Infinity, networkMode:'always',
    queryFn:() => request<LocalBank|null>(path)})
  const bank = loaded.data ?? empty
  const opened = bank.items.length > 0
  const {folder, subject, module, index} = bank.cursor
  const matches = useMemo(() => bank.items.filter(q => folder !== undefined ? q.path.startsWith(folder)
    : q.subject === subject && (!module || q.module.startsWith(module.slice(0,2)))), [bank.items,folder,subject,module])
  const view = pack.views.find(v => v.subject === (subject ?? matches[index]?.subject)) ?? pack.views[0]
  const saving = useMutation({scope:{id:path}, networkMode:'always', gcTime:0,
    mutationFn:(cursor:Position) => opened ? request(path,'PATCH',cursor) : request(path,'PUT',{...empty,cursor})})
  function move(cursor:Position) {
    client.setQueryData(queryKey, {...bank,cursor})
    if (!server) saving.mutate(cursor)
  }
  const open = useMutation({scope:{id:path}, networkMode:'always', gcTime:0,
    mutationFn:async (input:File | File[] | null) => {
      if (!input) {
        await request(path,'DELETE')
        return empty
      }
      update('')
      const next = await readFiles(input, space, view.subject, (n,total) => update(n + ' / ' + total))
      const available = pack.views.filter(v => next.items.some(item => item.subject === v.subject))
      const cursor = available.length ? start(available.includes(view) ? view : available[0], next.items)
        : {folder:'',index:0}
      const result = {...next, cursor}
      await request(path,'PUT',result)
      return result
    }, onSuccess:data => client.setQueryData(queryKey,data)})
  if (loaded.isLoading) return <p role="status">{t('正在打开本机题库…','Opening local bank…')}</p>
  if (loaded.error) return <p role="alert">{t('题库读取失败。','Could not load the bank.')}
    <button onClick={() => loaded.refetch()}>{t('重试','Retry')}</button>
  </p>
  return <>
    <header>
      <h2>{t(...pack.name)}</h2>
      <select aria-label={t('专项练习','Practice area')} disabled={open.isPending}
        value={subject ?? ''} onChange={event => move(start(pack.views.find(v => v.subject === event.target.value)!, bank.items))}>
        {folder !== undefined && <option value="" disabled>{t('按目录练习','By folder')}</option>}
        {pack.views.map(v => <option key={v.subject} value={v.subject}>{t(...v.title)}</option>)}
      </select>
    </header>
    {!server && <div className="vf-bank-actions">
      <label className="vf-pack-file"><FolderOpen aria-hidden />
        {opened ? t('更换本机题库','Change local bank') : t('打开本机题库','Open local bank')}
        <input ref={open.isPending ? undefined : ref} type="file" className="sr-only" aria-label={t('选择题库文件夹','Choose bank folder') + ' · Obsidian-v2 / DeepTutor-v2'}
          multiple {...{webkitdirectory:''}}
          disabled={open.isPending} onChange={e => {
            const files = Array.from(e.target.files!)
            if (files.length) open.mutate(files)
            e.target.value = ''
          }}/>
      </label>
      <label className="vf-pack-file"><FileArchive aria-hidden />{t('打开题库 ZIP','Open bank ZIP')}
        <input type="file" className="sr-only" accept=".zip" disabled={open.isPending} onChange={e => {
          if (e.target.files?.length) open.mutate(e.target.files[0])
          e.target.value = ''
        }}/>
      </label>
      {opened && <button disabled={open.isPending} onClick={() => open.mutate(null)}>{t('关闭题库','Close bank')}</button>}
    </div>}
    {open.isPending && <p role="status">{t('正在读取题卡…','Reading cards…')} {progress}</p>}
    {open.error && <p role="alert">{open.error instanceof DuplicateCardPath
      ? t('题库未更新。检测到同名文件，无法区分目录。请将整个题库按原目录压缩为 ZIP 后打开。',
        'Bank unchanged. Files have duplicate paths. Open a ZIP that keeps the original folders.')
      : t('题库未更新。请检查学科、文件和本机存储空间。','Bank unchanged. Check subjects, files and local storage.')}</p>}
    {saving.error && <p role="alert">{t('未能保存题序。','Could not save your position.')}
      <button onClick={() => saving.mutate(bank.cursor)}>{t('重试','Retry')}</button>
    </p>}
    {!open.isPending && opened && <BankTree space={space.id} items={bank.items} folder={folder} active={matches[index]?.path} move={move}/>}
    {!open.isPending && <Practice space={space} view={view} bank={bank} matches={matches} move={move}
      warmups={chapter?.area === view.subject ? chapter.warmups : undefined}/>}
    {!server && !opened && chapter && <a href={chapter.download} target="_blank" rel="noreferrer" className="om-setup-guide">
      {t('下载 11408 题库 ZIP','Download 11408 bank ZIP')}
    </a>}
    {server ? <p>{t('在本地独立模式打开自己的题库。','Open your own bank in standalone mode.')}</p> :
      <p className="om-muted-note">{opened
        ? t('题卡和插图已存到本机。关闭题库会移除这份副本，已提交的作答会保留。',
          'Cards and figures are stored locally. Closing the bank removes this copy and keeps submitted responses.')
        : t('可直接打开题库 ZIP，或选择整个文件夹。会保留子目录和插图，下次自动打开。',
          'Open a bank ZIP or select a whole folder. Subfolders and figures are kept for next time.')}</p>}
    <p className="om-muted-note">{t('专项练习只供自测。要参加章节测验，请导入资料后选择「直接测」。',
      'Drills are for self-study. To take a chapter quiz, import materials and choose Quiz now.')}</p>
    {bank.skipped.length > 0 && <details>
      <summary>{t(`跳过 ${bank.skipped.length} 张无效题卡`,`Skipped ${bank.skipped.length} invalid cards`)}</summary>
      {bank.skipped.map(path => <p key={path}>{fileLabel(path)}</p>)}
    </details>}
    {view.mode === 'coverage' && <details className="vf-bank">
      <summary>{t('考点覆盖与教材约定','Coverage and conventions')}<ChevronDown aria-hidden /></summary>
      {coverage}
    </details>}
  </>
}
