import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, FileText, Folder, FolderTree } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { request } from '../api'
import { useLanguage } from '../language'
import type { LocalBank, Position } from './examBank'

type FolderNode = {
  path:string; count:number; folders:Map<string,FolderNode>
  files:{name:string; path:string; index:number; id:string}[]
}

// Card order within a directory also defines its exercise order, including descendants.
function tree(items:LocalBank['items']) {
  const root: FolderNode = {path:'', count:0, folders:new Map(), files:[]}
  for (const item of items) {
    const parts = item.path.split('/')
    const name = parts.pop()!
    let node = root
    node.count++
    for (const part of parts) {
      let folder = node.folders.get(part)
      if (!folder) {
        folder = {path:node.path + part + '/', count:0, folders:new Map(), files:[]}
        node.folders.set(part,folder)
      }
      node = folder
      node.count++
    }
    node.files.push({name,path:item.path,index:node.count-1,id:item.id})
  }
  return root
}

type Navigation = {folder?:string; active?:string; counts?:Record<string,number>; choose:(path:string,index:number) => void}

function Branch({node, depth, nav}: {node:FolderNode; depth:number; nav:Navigation}) {
  const {t} = useLanguage()
  const root = !node.path
  const [open,toggle] = useState(root || !!nav.active?.startsWith(node.path))
  const name = root ? t('全部题目','All questions') : node.path.split('/').at(-2)!
  const pad = Math.min(depth,6)*12
  return <li>
    <div className="vf-bank-branch" style={{paddingInlineStart:pad}}>
      {!root && <button className="vf-bank-expand" aria-expanded={open}
        aria-label={(open ? t('收起目录 ','Collapse folder ') : t('展开目录 ','Expand folder ')) + node.path.slice(0,-1)}
        onClick={() => toggle(!open)}>{open ? <ChevronDown aria-hidden/> : <ChevronRight aria-hidden/>}</button>}
      <button aria-pressed={nav.folder === node.path} onClick={() => nav.choose(node.path,0)}
        aria-label={t('练习目录 ','Practice folder ') + (root ? name : node.path.slice(0,-1))}>
        <Folder aria-hidden/><span>{name}</span><small>{node.count} {t('题','items')}</small>
      </button>
    </div>
    {open && <ul>
      {[...node.folders].map(([name,child]) => <Branch key={name} node={child} depth={depth+1} nav={nav}/>)}
      {node.files.map(file => <li key={file.path} style={{paddingInlineStart:pad+44}}>
        <button aria-current={file.path === nav.active ? 'page' : undefined}
          aria-label={t('练习题卡 ','Practice item ') + file.path} onClick={() => nav.choose(node.path,file.index)}>
          <FileText aria-hidden/><span>{file.name}</span>
          {nav.counts?.[file.id] && <small>{t(`已练 ${nav.counts[file.id]} 次`,`Practiced ${nav.counts[file.id]} times`)}</small>}
        </button>
      </li>)}
    </ul>}
  </li>
}

export function BankTree({space, items, active, folder, move}: {
  space:string; items:LocalBank['items']; active?:string; folder?:string; move:(cursor:Position) => void
}) {
  const {t} = useLanguage()
  const root = useMemo(() => tree(items),[items])
  const picker = useRef<HTMLDetailsElement>(null)
  const [open,show] = useState(false)
  const counts = useQuery({queryKey:['drill-counts',space],enabled:open,gcTime:0,
    queryFn:() => request<Record<string,number>>('/'+space+'/drills')})
  function choose(folder:string,index:number) {
    move({folder,index})
    picker.current!.open = false
    picker.current!.querySelector('summary')!.focus({preventScroll:true})
  }
  return <details className="vf-bank vf-bank-tree" ref={picker} onToggle={e => show(e.currentTarget.open)}>
    <summary><FolderTree aria-hidden/>{t('题库目录','Bank folders')} · {folder === undefined
      ? root.count + t(' 题',' items') : folder ? folder.slice(0,-1) : t('全部题目','All questions')}
      <ChevronDown aria-hidden/>
    </summary>
    {open && <>
      <p className="om-muted-note">{t('点箭头展开目录，点文件夹名称练习其中的全部题目。',
        'Expand a folder with the arrow. Select its name to practice all questions inside.')}</p>
      {counts.error && <p role="alert">{t('无法读取练习次数。','Could not load practice counts.')}</p>}
      <ul className="vf-bank-list"><Branch node={root} depth={0} nav={{folder,active,choose,counts:counts.data}}/></ul>
    </>}
  </details>
}
