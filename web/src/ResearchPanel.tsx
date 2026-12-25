import { Combobox } from './Popover'
import { useState } from 'react'
import { ChevronDown, FileSearch } from 'lucide-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { request } from './api'
import { useLanguage } from './language'
import type { Gap, Paper, SearchGap, SearchPreview } from './knowledgeFrontier'

export function KnowledgeFrontier({ space }: {space:string}) {
  const { t } = useLanguage()
  const [open,setOpen] = useState(false)
  const [selection, setSelection] = useState<Gap>()
  const [terms,setTerms] = useState<string>()
  const path = '/'+space+'/frontier'
  const topics = useQuery({
    queryKey:['frontier',space],queryFn:()=>request<Gap[]>(path),enabled:open,gcTime:0,networkMode:'always',
  })
  const search = useMutation({
    networkMode:'always',gcTime:0,
    mutationFn:(body:SearchGap)=>request<{preview:SearchPreview}|{papers:Paper[]}>(path,'POST',body),
  })
  const gap = selection ?? topics.data?.[0]
  const preview = search.data && 'preview' in search.data ? search.data.preview : undefined
  const value = terms ?? gap?.topic ?? ''
  const query = value.trim()
  return <details className="om-panel-card vf-frontier" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary><FileSearch aria-hidden />{t('查阅近期论文','Recent research')}<ChevronDown aria-hidden /></summary>
    {open && <div className="grid gap-3">
      {topics.isFetching && <p role="status">{t('正在核对学习范围…','Checking scope…')}</p>}
      {topics.error && <p role="alert">{t('无法读取考点。','Cannot read topics.')}</p>}
      {topics.isSuccess && !gap && <p>{t('当前没有待复习或待核验的考点。','No topics to review or verify in this scope.')}</p>}
      {gap && <fieldset disabled={search.isPending || topics.isFetching} className="grid min-w-0 gap-2">
        <label>{t('当前考点','Current topic')}
          <Combobox value={gap.topic} onChange={value => {
            setSelection(topics.data!.find(item => item.topic === value)!)
            setTerms(undefined)
            search.reset()
          }} options={topics.data!.map(item=>({value:item.topic,label:item.topic}))} />
        </label>
        <p className="om-muted-note">{gap.reason==='review' ? t('来自补弱队列','In the review queue') :
          t('尚未核验掌握情况','Mastery not yet verified')}</p>
        <label>{t('检索词','Search terms')}
          <input maxLength={120} value={value} onChange={e=>{setTerms(e.target.value);search.reset()}}/>
        </label>
        <p className="om-muted-note">{t('可改为英文术语。仅查阅 arXiv 近三年的摘要，不会自动导入。每次检索至少间隔 3 秒。',
          'Read arXiv abstracts from the last three years without importing them. Allow at least 3 seconds between searches.')}</p>
        {preview ? <>
          <div className="source-preview">
            <strong>{preview.provider}</strong>
            <p>{t('只发送检索词','Send only the search terms')} · {preview.query}</p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button onClick={()=>search.reset()}>{t('取消','Cancel')}</button>
            <button className="primary" onClick={()=>search.mutate({topic:gap.topic,query,consent:preview})}>
              {t('仅检索这一次','Search once')}
            </button>
          </div>
        </> : <button disabled={!query || query.length>120 || /["\\\p{Cc}]/u.test(query)}
          onClick={()=>search.mutate({topic:gap.topic,query})}>{t('预览检索','Preview search')}</button>}
      </fieldset>}
      {search.isPending && <p role="status">{t('正在核对请求…','Checking request…')}</p>}
      {search.error && <p role="alert">{t('暂时无法检索，请稍后重试。网站限制跨域读取时可连接服务器。','Search unavailable. Retry later or connect a server if the site blocks cross-origin reads.')}</p>}
      {search.data && 'papers' in search.data && (search.data.papers.length ? search.data.papers.map(paper=>
        <section key={paper.url} className="grid gap-1">
          <a href={paper.url} target="_blank" rel="noreferrer">{paper.title}</a>
          <time className="om-muted-note">{paper.published} · arXiv</time>
          <p>{paper.abstract}</p>
        </section>) : <p>{t('没有近期摘要，请调整检索词。','No recent abstracts. Try other search terms.')}</p>)}
    </div>}
  </details>
}
