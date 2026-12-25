import { Popover } from './Popover'
import { ArrowDownUp, ArrowLeft, ArrowRight, ArrowUpDown, BookOpen, ChevronRight, ChevronsLeft, ChevronsRight, FilePlus2, FileText, FolderClosed, GraduationCap, House, ListFilter, Menu, MessageCircle, Plus, Search, SlidersHorizontal, SquarePen, Upload, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Space } from './api'
import { Brand } from './Brand'
import { useHomeChat } from './HomeChat'
import { Sample } from './packs/Sample'
import { packs } from './packs/domain'
import { HomeLearning, useLearning, type OpenSpace } from './HomeLearning'
import { useLanguage } from './language'
import { useSettings } from './Settings'
import './Home.css'

type Shelf = 'home' | 'learn' | 'sources'
type Dialog = { type: 'exam' | 'destination' } | { type: 'create'; pack: string; importSources: boolean }
type Entry = { id: string; title: string; detail?: string; active?: boolean; open: () => void }

export function Home({ catalog, open, form, desktop, page, chatId, visitShelf }: {
  catalog: Space[]; open: OpenSpace; form: (pack: string, importSources: boolean) => ReactNode; desktop: boolean
  page: Shelf; chatId?: string; visitShelf: (page: Shelf) => void
}) {
  const { t, ui } = useLanguage()
  const settings = useSettings(catalog)
  const chat = useHomeChat({ chatId, configure: settings.configure, createFor })
  const [sidebar, setSidebar] = useState(desktop)
  const [search, setSearch] = useState<'global' | 'local'>()
  const [filter, setFilter] = useState('')
  const [reverse, setReverse] = useState(false)
  const searchButton = useRef<HTMLButtonElement>(null)
  const globalButton = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [scope, setScope] = useState<Dialog>()
  const global = search === 'global'
  const term = filter.trim().toLocaleLowerCase()
  const localQuery = global ? '' : term
  const learning = useLearning(catalog, open, page === 'sources' || (global && !!term))
  const active = !!(chatId || chat.conversation)
  const [hour] = useState(() => new Date().getHours())
  const greeting = hour < 5 || hour >= 22 ? t('夜深了。', 'It’s late today.')
    : hour < 12 ? t('早上好。', 'Good morning.')
    : hour < 17 ? t('下午好。', 'Good afternoon.') : t('晚上好。', 'Good evening.')
  const tabs = [
    ['home', House, t('首页', 'Home')],
    ['learn', BookOpen, t('学习', 'Learning')],
    ['sources', FolderClosed, t('资料', 'Sources')],
  ] as const
  useLayoutEffect(() => { setSidebar(desktop) }, [desktop])
  useLayoutEffect(closeNavigation, [page, chatId])
  useLayoutEffect(() => {
    if (!scope) return
    const panel = dialog.current!
    if (!panel.open) panel.showModal()
    panel.querySelector<HTMLElement>('input, .vf-pick-list button')?.focus()
  }, [scope])

  function createFor(pack: string, importSources: boolean) {
    setScope({ type: 'create', pack, importSources })
  }
  const create = () => createFor('', false)
  function add() {
    if (!catalog.length) createFor('', true)
    else setScope({ type: 'destination' })
  }
  function closeSearch() {
    setSearch(undefined)
    setFilter('')
    searchButton.current?.focus()
  }
  function closeNavigation() {
    setSearch(undefined)
    setFilter('')
    setReverse(false)
    if (!desktop) setSidebar(false)
  }
  function visit(next: Shelf) {
    closeNavigation()
    if (next !== page) visitShelf(next)
  }
  function select(id: string | null) {
    closeNavigation()
    if (id !== chatId) chat.select(id)
  }

  const conversations = t('历史对话', 'Conversations')
  const spaces = t('学习空间', 'Study spaces')
  const entries: { title: string; icon: typeof BookOpen; items: Entry[] }[] = [{
    title: conversations, icon: MessageCircle,
    items: chat.sessions.map(item => ({
      id: item.id, title: item.title, active: item.id === chatId, open: () => select(item.id),
      detail: new Date(item.updated).toLocaleDateString(ui, { month: 'short', day: 'numeric' }),
    })),
  }, {
    title: spaces, icon: BookOpen,
    items: learning.spaces.map(item => ({id:item.id, title:item.title, open:() => learning.open(item.id)})),
  }]
  if (global && term) entries.push({
    title: t('资料', 'Sources'), icon: FileText,
    items: learning.sources.map(item => ({id:item.space+':'+item.id, title:item.name, detail:item.title,
      open:() => learning.open(item.space, item.path)})),
  })
  function results(group: typeof entries[number], query: string) {
    return group.items.filter((item,i) => item.title.toLocaleLowerCase().includes(query) ||
      group.title === conversations && chat.sessions[i].messages.some(m => m.content.toLocaleLowerCase().includes(query)))
  }
  const local = entries[page === 'home' ? 0 : 1]
  const filtered = results(local, localQuery)
  const groups = global && term ? entries.map(group => ({ ...group, items: results(group,term) })).filter(group => group.items.length) : []
  const matches = global ? groups.flatMap(group => group.items) : filtered
  function renderItems(items: Entry[], Icon: typeof BookOpen) {
    return items.map(item => <button key={item.id} aria-label={item.title}
      aria-current={item.active ? 'page' : undefined} onClick={item.open}>
      <Icon aria-hidden/><span>{item.title}</span>{item.detail && <small>{item.detail}</small>}
    </button>)
  }
  const searching = global && !!term && learning.pending
  const findAll = t('全局搜索', 'Search everywhere')
  const findHere = page === 'home' ? t('搜索对话', 'Search conversations') : t('搜索空间', 'Search spaces')
  function searchToggle(mode: 'global' | 'local') {
    const Icon = mode === 'global' ? Search : ListFilter
    const name = mode === 'global' ? findAll : findHere
    return <button ref={mode === 'global' ? globalButton : undefined} aria-label={name} title={name} aria-expanded={search === mode}
      onClick={event => {
        if (search === mode) return closeSearch()
        searchButton.current = event.currentTarget
        setSearch(mode)
        setFilter('')
      }}><Icon aria-hidden/></button>
  }
  const searchField = <div className="vf-sidebar-search" role="search">
    <input autoFocus={!global} type="search" value={filter} aria-label={global ? findAll : findHere}
      placeholder={global ? t('搜索空间、资料和对话', 'Spaces, sources and chats') : findHere}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') { event.preventDefault(); closeSearch() }
        if (event.key === 'Enter' && !searching && matches.length === 1) matches[0].open()
      }} onChange={event => setFilter(event.target.value)}/>
    <button aria-label={t('关闭搜索', 'Close search')} onClick={closeSearch}><X aria-hidden/></button>
  </div>
  const newSpace = <button className="vf-secondary" onClick={create} aria-haspopup="dialog">
    <FilePlus2 aria-hidden/>{t('新建空间', 'New space')}
  </button>
  const toggle = <button aria-label={sidebar ? t('折叠侧栏', 'Collapse sidebar') : t('展开侧栏', 'Expand sidebar')}
    aria-expanded={sidebar} aria-controls="home-sidebar" onClick={() => { closeSearch(); setSidebar(!sidebar) }}>
    {sidebar ? <ChevronsLeft aria-hidden/> : desktop ? <ChevronsRight aria-hidden/> : <Menu aria-hidden/>}
  </button>
  const library = <HomeLearning key={page} learning={learning} page={page} create={create} add={add} allSpaces={() => visit('learn')}/>

  return <>
    {settings.drawer}
    <div className="vf-home">
      {sidebar && <aside id="home-sidebar" aria-label={t('工作台', 'Workspace')}>
        <div className="vf-home-bar">
          <Brand onClick={closeNavigation}/>{searchToggle('global')}{toggle}
        </div>
        {global && <Popover anchor={globalButton} role="region" aria-label={findAll} align="end"
          className="vf-home-links vf-global-search" onDismiss={() => { setSearch(undefined); setFilter('') }}>
          {searchField}
          {groups.map(({ title, icon, items }) => <section key={title}>
            <h2>{title}<span>{items.length}</span></h2>
            {renderItems(items, icon)}
          </section>)}
          {searching && <p role="status">{t('正在搜索资料…', 'Searching sources…')}</p>}
          {learning.failed && <p role="alert">{t('部分资料无法读取。', 'Some sources are unavailable.')}</p>}
          {term && !searching && !matches.length && <p>{t('未找到匹配项', 'No matches')}</p>}
        </Popover>}
          <nav className="vf-shelves" aria-label={t('导航', 'Navigation')}>
            {tabs.map(([id, Icon, name]) => <button key={id} aria-label={name} title={name}
              aria-current={page === id ? 'page' : undefined} onClick={() => id === 'home' && active ? select(null) : visit(id)}>
              <Icon aria-hidden/>{name}
            </button>)}
          </nav>
          {page === 'home' && newSpace}
        <div className="vf-home-links" key={page}>
          <section>
            <h2>{local.title}<span>{filtered.length}</span>
              <button aria-label={t('反向排序', 'Reverse order')} aria-pressed={reverse} onClick={() => setReverse(!reverse)}>
                {reverse ? <ArrowDownUp aria-hidden/> : <ArrowUpDown aria-hidden/>}
              </button>
              {searchToggle('local')}
            </h2>
            {search === 'local' && searchField}
            {renderItems(reverse ? filtered.slice().reverse() : filtered, local.icon)}
            {!filtered.length && <p>{localQuery ? t('未找到匹配项','No matches') :
              page === 'home' ? t('暂无对话','No conversations yet') : t('暂无学习空间','No spaces yet')}</p>}
          </section>
        </div>
        <footer>
          {settings.trigger}
          <button className="vf-new-chat" onClick={() => select(null)}><SquarePen aria-hidden/>{t('新对话', 'New conversation')}</button>
        </footer>
      </aside>}
      <main hidden={!desktop && sidebar}>
        {!sidebar && <div className="vf-home-bar"><Brand/>{toggle}{page === 'home' && newSpace}</div>}
        {page === 'home' ? <div className={active ? 'vf-chat-area' : 'vf-dashboard'}>
          {!active && <div className="vf-overview">
            <header className="vf-intro">
              <h1>{greeting}</h1>
              {!catalog.length && <p>{t('用自己的资料开始学习，或选择考试做练习。', 'Start with your materials or choose an exam to practice.')}</p>}
              <div className="vf-start">
                <button className="primary" onClick={add} aria-haspopup="dialog">
                  <Upload aria-hidden/>{t('添加资料', 'Add sources')}
                </button>
                <button className="vf-secondary" onClick={() => setScope({ type: 'exam' })} aria-haspopup="dialog">
                  <GraduationCap aria-hidden/>{t('选择考试', 'Choose exam')}
                </button>
              </div>
            </header>
            {!!catalog.length && library}
            <div className="vf-sample"><Sample open={learning.open}/></div>
          </div>}
          <header className="vf-chat-header">
            {active ? <>
              <button className="vf-secondary" onClick={() => select(null)}><ArrowLeft aria-hidden/>{t('返回首页', 'Back to home')}</button>
              <span className="truncate" title={chat.current?.title}>{chat.current?.title ?? t('新对话', 'New chat')}</span>
            </> : <h2>{t('向 AI 提问', 'Ask AI')}</h2>}
            <button aria-label={t('模型设置', 'Model settings')} title={t('模型设置', 'Model settings')} onClick={settings.configure}><SlidersHorizontal aria-hidden/></button>
            <button aria-label={t('开始新对话', 'Start new chat')} title={t('开始新对话', 'Start new chat')} onClick={() => select(null)}><SquarePen aria-hidden/></button>
          </header>
          {active && <div className="vf-history">{chat.conversation}</div>}
          <div className="vf-composer">{chat.composer}</div>
        </div> : library}
      </main>
      <dialog ref={dialog} className="om-import-dialog vf-create" aria-labelledby="vf-create-title" onClose={() => setScope(undefined)}>
        {scope && <>
          <header>
            <h2 id="vf-create-title">{scope.type === 'exam' ? t('选择考试', 'Choose an exam') :
              scope.type === 'destination' ? t('添加到哪个空间？', 'Choose a space') : t('新建学习空间', 'Create a space')}</h2>
            <button aria-label={scope.type === 'create' ? t('取消新建', 'Cancel creation') : t('取消', 'Cancel')}
              onClick={() => dialog.current!.close()}><X aria-hidden/></button>
          </header>
          {scope.type === 'create' ? form(scope.pack, scope.importSources) : <div className="vf-pick-list">
            {scope.type === 'exam' ? [...packs].map(([id, pack]) =>
              <button className="vf-secondary" key={id} onClick={() => createFor(id, false)}>
                <GraduationCap aria-hidden/>{t(...pack.name)}<ChevronRight aria-hidden/>
              </button>) : <>
              {learning.spaces.map(item => <button className="vf-secondary" key={item.id}
                disabled={item.status?.pending}
                onClick={() => learning.open(item.id, undefined, 'import')}>
                <BookOpen aria-hidden/>{item.title}
                {item.status?.pending ? <small>{t('作答中', 'In progress')}</small> : <ArrowRight aria-hidden/>}
              </button>)}
              <button className="primary" onClick={() => createFor('', true)}>
                <Plus aria-hidden/>{t('新建并添加资料', 'Add to a new space')}
              </button>
            </>}
          </div>}
        </>}
      </dialog>
    </div>
  </>
}
