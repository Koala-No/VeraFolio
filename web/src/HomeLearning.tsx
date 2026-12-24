import { useQuery } from '@tanstack/react-query'
import { ArrowRight, BookOpen, BookText, ChevronRight, ClipboardCheck, FileText, FolderClosed, Pin, Plus, Route, Upload } from 'lucide-react'
import { useState } from 'react'
import { request, type Space, type SpaceOverview } from './api'
import { useLanguage, type Translate } from './language'
import { preferenceKey } from './persistence'
import { server } from './storage'

export type OpenSpace = (id: string, source?: string, action?: 'import' | 'review') => void
type Learning = ReturnType<typeof useLearning>
const icons = { space: BookOpen, mastery: Route, practice: ClipboardCheck, reading: BookText }

const spaceKey = (id: string, field: string) => preferenceKey([field, server, id].join(':'))

export function useLearning(catalog: Space[], navigate: OpenSpace, includeSources: boolean) {
  const overview = useQuery({
    queryKey: ['overview', catalog.map(item => item.id)],
    queryFn: () => request<SpaceOverview[]>('/overview'),
    enabled: catalog.length > 0, gcTime: 0,
  })
  const [pinned, setPinned] = useState(() => new Set(catalog.filter(({ id }) =>
    localStorage.getItem(spaceKey(id, 'pin')) === 'yes').map(item => item.id)))
  const [visits] = useState(() => new Map(catalog.map(({ id }) => [id, Number(localStorage.getItem(spaceKey(id, 'visits')))])))
  const pending = overview.isLoading
  const failed = overview.isError
  const index = new Map(overview.data?.map(item => [item.id, item]))
  const spaces = catalog.map(space => ({
    ...space, status: index.get(space.id), pinned: pinned.has(space.id),
    title: space.subject + ' · ' + space.chapter, visits: visits.get(space.id) ?? 0,
  })).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.visits - a.visits
    || (b.status?.updated ?? 0) - (a.status?.updated ?? 0))
  const sources = includeSources ? spaces.flatMap(space => space.status ? space.status.sources.map(item => ({
    ...item, space: space.id, title: space.title, path: item.page ? item.id + '/pages/' + item.page : undefined,
  })) : []) : []
  function pin(id: string) {
    const next = new Set(pinned)
    const key = spaceKey(id, 'pin')
    if (next.delete(id)) localStorage.removeItem(key)
    else {
      localStorage.setItem(key, 'yes')
      next.add(id)
    }
    setPinned(next)
  }
  const open: OpenSpace = (id, source, action) => {
    const key = spaceKey(id, 'visits')
    localStorage.setItem(key, String(Number(localStorage.getItem(key)) + 1))
    navigate(id, source, action)
  }
  return { spaces, sources, pending, failed, open, pin }
}

function statusText(status: SpaceOverview, t: Translate) {
  if (status.pending) return t('继续作答', 'Resume')
  if (status.kind === 'space') return t('未开始', 'Not started')
  if (status.kind === 'practice') return t('继续练习', 'Continue practice')
  if (status.kind === 'mastery' && status.progress !== undefined)
    return t('暂时掌握 ', 'Provisional mastery ') + status.progress + '%'
  return status.total ? t('阅读 ', 'Reading ') + status.position + '/' + status.total : t('继续学习', 'Continue studying')
}

function StudyList({ learning, items }: { learning: Learning; items: Learning['spaces'] }) {
  const { t } = useLanguage()
  return <ul className="vf-study-list">
    {items.map(({ id, title, pinned, status }) => {
      const Icon = status ? icons[status.kind] : BookOpen
      const label = pinned ? t('取消固定', 'Unpin from home') : t('固定到首页', 'Pin to home')
      return <li key={id}>
        <button className="vf-study-open" onClick={() => learning.open(id)}>
          <Icon aria-hidden/>
          <span><strong id={'vf-space-' + id}>{title}</strong>
            {status && statusText(status, t)}
          </span>
          {!status?.due && <ChevronRight aria-hidden/>}
        </button>
        {status && status.due > 0 && <button className="vf-review-due" aria-describedby={'vf-space-' + id}
          onClick={() => learning.open(id, undefined, 'review')}>
          {t('复习 ' + status.due + ' 题', 'Review ' + status.due)}<ArrowRight aria-hidden/>
        </button>}
        <button className="vf-pin" title={label} aria-label={label} aria-pressed={pinned}
          aria-describedby={'vf-space-' + id} onClick={() => learning.pin(id)}>
          <Pin aria-hidden fill={pinned ? 'currentColor' : 'none'}/>
        </button>
      </li>
    })}
  </ul>
}

export function HomeLearning({ learning, page, create, add, allSpaces }: {
  learning: Learning; page: 'home' | 'learn' | 'sources'; create: () => void; add: () => void; allSpaces: () => void
}) {
  const { t } = useLanguage()
  const { spaces, sources, pending, failed, open } = learning
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const term = query.trim().toLowerCase()
  const documents = page === 'sources'
  const due = spaces.reduce((count, space) => count + (space.status?.due ?? 0), 0)
  const counts = !pending && !failed && !!spaces.length && !documents &&
    <span className="vf-due-total" data-due={due > 0}>{t('今日待复习 ' + due + ' 题', due + ' due today')}</span>
  const load = <>
    {failed && <p role="alert">{t('部分空间无法读取，请刷新重试。', 'Some spaces could not be loaded. Refresh to retry.')}</p>}
    {pending && <p role="status">{t('正在读取…', 'Loading…')}</p>}
  </>
  if (page === 'home') {
    const frequent = spaces.filter((space, index) => index < 3 || space.pinned || space.status?.due)
    return <section className="vf-frequent" aria-labelledby="vf-frequent-title">
      <header>
        <h2 id="vf-frequent-title">{t('常用空间', 'Frequent spaces')}</h2>
        {counts}
        <button onClick={allSpaces}>{t('全部空间', 'All spaces')}<ChevronRight aria-hidden/></button>
      </header>
      {load}
      <StudyList learning={learning} items={frequent}/>
    </section>
  }
  const visibleSpaces = spaces.filter(item => (filter === 'all' || item.status?.kind === filter)
    && item.title.toLowerCase().includes(term))
  const visibleSources = sources.filter(item => (item.name + ' ' + item.title).toLowerCase().includes(term))
  const search = documents ? t('搜索资料', 'Search sources') : t('搜索学习记录', 'Search your learning')
  const labels = {
    all: t('全部学习', 'All learning'), space: t('未开始', 'Not started'), mastery: t('掌握进度', 'Mastery'),
    practice: t('练习', 'Practice'), reading: t('阅读', 'Reading'),
  }
  const empty = documents ? !sources.length : !spaces.length
  return <section className="vf-catalog">
    <header>
      <h1>{documents ? t('我的资料', 'Your sources') : t('我的学习', 'Your learning')}</h1>
      {counts}
      <div className="vf-catalog-actions">
        <button className={documents ? 'vf-secondary' : 'primary'} onClick={create} aria-haspopup="dialog">
          <Plus aria-hidden/>{t('创建空间', 'Create space')}
        </button>
        {documents && <button className="primary" onClick={add} aria-haspopup="dialog">
          <Upload aria-hidden/>{t('添加资料', 'Add sources')}
        </button>}
      </div>
    </header>
    <div className="vf-filters">
      {!documents && <div role="group" aria-label={t('学习分类', 'Learning filters')}>
        {Object.entries(labels).map(([key, name]) =>
          <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{name}</button>)}
      </div>}
      <input type="search" aria-label={search} placeholder={search} value={query} onChange={event => setQuery(event.target.value)}/>
    </div>
    {load}
    {!pending && !failed && !(documents ? visibleSources.length : visibleSpaces.length) && <div className="vf-empty">
      {documents ? <FolderClosed aria-hidden/> : <BookOpen aria-hidden/>}
      <p>{!empty ? t('未找到匹配项', 'No matches') : documents ? t('暂无资料', 'No sources yet') : t('暂无学习空间', 'No spaces yet')}</p>
      {!empty ? <button className="vf-secondary" onClick={() => { setQuery(''); setFilter('all') }}>{t('重置筛选', 'Clear filters')}</button> :
        <p>{documents ? t('点击「添加资料」，选择文件或粘贴文字。', 'Choose Add sources to upload a file or paste text.') :
          t('创建一个空间，开始阅读和练习。', 'Create a space to start reading and practicing.')}</p>}
    </div>}
    {documents ? <ul className="vf-sources">
      {visibleSources.map(item => <li key={item.space + ':' + item.id}>
        <button onClick={() => open(item.space, item.path)}>
          <FileText aria-hidden/>
          <span><strong>{item.name}</strong>{item.title}</span>
          <small>{t(item.count + ' 个单元', 'Units · ' + item.count)}</small>
        </button>
      </li>)}
    </ul> : <StudyList learning={learning} items={visibleSpaces}/>}
  </section>
}
