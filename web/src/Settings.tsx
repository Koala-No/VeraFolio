import { Popover } from './Popover'
import { fieldRadius } from './fieldRadius'
import { preferenceKey } from './persistence'
import { DomainSettings } from './packs/DomainPack'
import { ArrowLeft, Brain, Check, CircleUserRound, Settings as Gear, ChevronUp, Database, Info, KeyRound, Layers, ListChecks, Palette, RefreshCw, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useRouter, useSearch } from '@tanstack/react-router'
import { Brand } from './Brand'
import type { Workbench, Space } from './api'
import { MemoryEditor } from './LearnerMemory'
import { DataManagement } from './DataManagement'
import { ReaderSettings } from './ReaderDisplay'
import { server } from './storage'
import { HubSync } from './HubSync'
import { Connection } from './Connection'
import { lessonText } from './lessonText'
import { LanguageControls, useLanguage } from './language'
import { MiddlewareSettings } from './Middleware'
import { providerPresets, setupGuide } from './providerPresets'
import { version } from '../package.json'
import { UpdateControls } from './Updates'
import './settings.css'

function Appearance() {
  const { t } = useLanguage()
  const [theme, setTheme] = useState(document.documentElement.dataset.themeChoice)
  function choose(choice: string) {
    localStorage.setItem('verafolio.theme', choice)
    window.dispatchEvent(new CustomEvent('verafolio:theme', { detail: choice }))
    setTheme(choice)
  }
  return <>
    <div className="om-themes" role="group" aria-label={t('主题', 'Theme')}>
      {[
        ['light', t('浅色', 'Light')],
        ['dark', t('深色', 'Dark')],
        ['system', t('跟随系统', 'System')],
        ['cream', t('奶油', 'Cream')],
        ['snow', t('雪白', 'Snow')],
        ['glass', t('玻璃', 'Glass')],
      ].map(([choice, label]) => (
        <button key={choice} type="button" aria-pressed={theme === choice} onClick={() => choose(choice)}>
          <svg viewBox="0 0 240 144" className="om-thumbnail" aria-hidden>
            {(choice === 'system' ? ['light', 'dark'] : [choice]).map((mode, index) =>
              <g key={mode} className={mode} clipPath={index ? 'inset(0 0 0 50%)' : undefined}>
                <rect width="240" height="144" fill="var(--paper)"/>
                <rect width="64" height="144" fill="var(--panel)"/>
                <rect x="74" y="16" width="152" height="114" rx="7" fill="var(--bg-surface)" stroke="var(--border)"/>
                <rect x="7" y="40" width="50" height="16" rx="5" fill="var(--paper)"/>
                <path d="M14 24h36 M14 71h32 M14 86h36 M14 101h27 M82 54h134 M82 68h112 M82 82h122"
                  fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" opacity=".4"/>
                <path d="M14 48h27 M82 33h72" stroke="currentColor" strokeWidth="5" strokeLinecap="round"/>
                <rect x="80" y="104" width="34" height="15" rx="4" fill="var(--action)"/>
                <circle cx="54" cy="48" r="2.5" fill="var(--action)"/>
              </g>
            )}
          </svg>
          <span>{label}{theme === choice && <Check aria-hidden/>}</span>
        </button>
      ))}
    </div>
    <p>{t('外观仅保存在此设备。跟随系统会自动切换浅色和深色。', 'Saved on this device. System follows your device’s light or dark mode.')}</p>
    <h2>{t('阅读设置', 'Reading settings')}</h2>
    <ReaderSettings />
  </>
}

function Avatar({name}: {name: string}) {
  const initial = Array.from(name.trim())[0]
  return initial ? <span className="om-initial" aria-hidden>{initial.toUpperCase()}</span> : <CircleUserRound aria-hidden/>
}

type StudySettings = { space: Workbench; refreshHistory: () => Promise<void> }

function Settings({study, catalog, close, name, setName, page}: {
  study?: StudySettings; catalog: Space[]; close: () => void; name: string; setName: (name: string) => void; page: string
}) {
  const space = study?.space
  const { t, ui } = useLanguage()
  const router = useRouter()
  const [goal, setGoal] = useState(() => localStorage.getItem(preferenceKey('goal')) ?? '')
  const shareGoal = preferenceKey('shareGoal')
  const groups = [
    {
      title: t('个人', 'Personal'),
      items: [
        { id: 'general', terms: '显示名称 姓名 让 AI 参考学习目标 name study goal avatar 头像 界面语言 模型输出语言 回答语言 interface language model output language',
          label: t('通用', 'General'), icon: SlidersHorizontal, title: t('通用设置', 'General preferences') },
        { id: 'appearance', terms: '主题 浅色 深色 跟随系统 奶油 雪白 玻璃 阅读设置 字号 行宽 正文字体 纸张颜色 theme light dark system cream snow glass reading settings text size line width typeface paper',
          label: t('外观', 'Appearance'), icon: Palette, title: t('外观', 'Appearance') },
      ],
    },
    {
      title: t('模型与服务', 'Models and services'),
      items: [
        { id: 'models', terms: '中间件 middleware 备用模型 重试 推理耗尽额度时 本机用量 backup model recovery reasoning device usage tokens 服务地址 服务厂商 联网搜索 百炼 API 密钥 主模型 任务模型 嵌入模型 provider URL API key main model task model embedding model web search ' + providerPresets.flatMap(p => [p.zh, p.en, p.url, p.model]).join(' '),
          label: t('模型与检索', 'Models and retrieval'), icon: KeyRound, title: t('模型设置', 'Model settings') },
        { id: 'retrieval', terms: '检索空间 向量库 向量提供方 检索索引 重建索引 本地词项向量 embedding provider search index rebuild sqlite pgvector qdrant',
          label: t('向量数据库', 'Vector database'), icon: Layers, title: t('向量数据库', 'Vector database') },
        { id: 'readiness', terms: '能力就绪矩阵 阅读与解析 AI 辅导 图像提取 沙箱核验 编译 复习播客 同步状态 readiness capability sandbox vision OCR docker podcast FFmpeg',
          label: t('就绪度', 'Readiness'), icon: ListChecks, title: t('服务状态', 'Service status') },
      ],
    },
    {
      title: study ? t('空间与应用', 'Space and app') : t('应用', 'App'),
      items: [
        { id: 'memory', terms: '学科包 督学简报 学习档案 记忆图谱 domain pack study briefs learner profile memory graph learnerprofile.md skill.md',
          label: t('记忆与技能', 'Memory and skills'), icon: Brain, title: t('学习记忆与技能', 'Learning memory and skills') },
        { id: 'sync', terms: '导出所选空间 导入归档 离线归档 连接设置 服务器地址 同步中心地址 备份 访问令牌 同步令牌 存储地址 存储类型 用户名 应用密码 坚果云 Jianguoyun Nextcloud R2 Cloudflare WebDAV / S3 offline archive import archive export selected spaces connection settings server url sync hub url sync token access token storage url username password fastapi',
          label: t('同步', 'Sync'), icon: RefreshCw, title: t('同步与连接', 'Sync and connections') },
        { id: 'data', terms: '危险操作 清空学习记录 清除此空间记忆 清除全部记忆 删除当前空间 delete space clear history clear space memory clear all memory danger',
          label: t('数据管理', 'Manage data'), icon: Database, title: t('数据管理', 'Data management') },
        { id: 'about', terms: 'VeraFolio 知隅 版本号 检查更新 下载并安装 version check for updates GitHub ' + version,
          label: t('关于', 'About'), icon: Info, title: t('关于知隅', 'About VeraFolio') },
      ],
    },
  ]
  const items = groups.flatMap(group => group.items)
  const available = (item: typeof items[number]) => !!study || (item.id !== 'memory' && item.id !== 'data')
  const active = items.find(item => item.id === page && available(item)) ?? items[0]
  const current = active.id
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const results = groups.map(group => ({
    ...group,
    items: group.items.filter(item => available(item) &&
      [item.label, item.title, item.terms].some(text => text.toLowerCase().includes(term))),
  })).filter(group => group.items.length)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const nextField = useRef<string | null>(null)
  const sync = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = dialog.current!
    panel.showModal()
    heading.current!.focus({ preventScroll: true })
    return () => panel.close()
  }, [])
  useEffect(() => {
    const container = sync.current!
    function reveal(event: Event) {
      const panel = event.target as HTMLDetailsElement
      if (panel.open && !panel.querySelector(':focus:not(summary)')) panel.scrollIntoView({ block: 'start' })
    }
    container.addEventListener('toggle', reveal, true)
    return () => container.removeEventListener('toggle', reveal, true)
  }, [])
  function focusField(field: string) {
    const body = heading.current!.parentElement!
    body.scrollTop = 0
    const match = field && Array.from(body.querySelectorAll<HTMLElement>('label, summary, button')).find(item =>
      !item.closest('[hidden]') && item.textContent.toLowerCase().includes(field.toLowerCase()))
    if (match) {
      const section = match.closest('details')
      if (section) section.open = true
      const target = match instanceof HTMLLabelElement ? match.control : match
      target?.focus()
    } else heading.current!.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (nextField.current === null) return
    focusField(nextField.current)
    nextField.current = null
  }, [current])
  function select(id: string, field = term) {
    setSearch('')
    if (id === current) return focusField(field)
    nextField.current = field
    void router.navigate({ to: '.', search: prev => ({ ...prev, settings: id }), hash: true, replace: true, resetScroll: false })
  }

  const label = t('个人设置', 'Personal settings')
  const dismiss = t('关闭设置', 'Close settings')
  const content = <section id="om-settings" aria-label={label}>
    <header>
      <Brand />
      {space && <span>{space.subject} · {lessonText(space.id, ui)(space.chapter)}</span>}
      <button type="button" className="om-icon-btn" aria-label={dismiss} aria-keyshortcuts="Escape" title={dismiss + ' (Esc)'} onClick={close}>
        <X aria-hidden/>
      </button>
    </header>
    <nav aria-label={t('设置分类', 'Settings categories')} onKeyDown={event => {
      if (event.key === 'Escape' && search && !event.nativeEvent.isComposing) {
        event.preventDefault()
        setSearch('')
      }
    }}>
      <button type="button" aria-label={t('返回', 'Back')} onClick={close}>
        <ArrowLeft aria-hidden/><span>{t('返回', 'Back')}</span>
      </button>
      <label className="om-settings-search">
        <input type="search" aria-label={t('搜索设置', 'Search settings')} placeholder={t('搜索设置', 'Search settings')}
          value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            if (results.length) select(results[0].items[0].id)
          }}/>
      </label>
      <div className="om-categories">
        {!results.length && <p role="status">{t('未找到匹配的设置', 'No matching settings')}</p>}
        {results.map(group => <div key={group.title}>
          <h2>{group.title}</h2>
          {group.items.map(({id, label, icon: Icon}) => (
            <button key={id} aria-current={current === id ? 'page' : undefined} onClick={() => select(id)}>
              <Icon aria-hidden/>{label}
            </button>
          ))}
        </div>)}
      </div>
    </nav>
    <div className="om-settings-body">
      <h1 tabIndex={-1} ref={heading}>{active.title}</h1>
      <div hidden={current !== 'general'}>
        <h2>{t('个人资料', 'Profile')}</h2>
        <div className="om-setting-rows">
          <label>{t('显示名称', 'Display name')}
            <input maxLength={48} value={name} onChange={event => {
              localStorage.setItem(preferenceKey('name'), event.target.value)
              setName(event.target.value)
            }}/>
          </label>
          <label><span id="om-goal-label">{t('学习目标', 'Study goal')}</span>
            <textarea ref={fieldRadius} aria-labelledby="om-goal-label" rows={2} maxLength={160} value={goal} onChange={event => {
              localStorage.setItem(preferenceKey('goal'), event.target.value)
              setGoal(event.target.value)
            }}/>
          </label>
        </div>
        <div className="om-setting-checkbox">
          <label>
            <input type="checkbox" aria-describedby="om-share-goal" defaultChecked={localStorage.getItem(shareGoal) === 'true'}
              onChange={event => localStorage.setItem(shareGoal, String(event.currentTarget.checked))} />
            {t('让 AI 参考学习目标', 'Let AI use my goal')}
          </label>
          <p id="om-share-goal">{t('仅在首页对话和空间追问时随问题发送，发送前可预览。', 'Sent with questions in Home chat and space follow-ups only. Preview it before sending.')}</p>
        </div>
        <h2>{t('语言偏好', 'Language preferences')}</h2>
        <LanguageControls />
        <p>{t('更改自动保存在此设备。', 'Changes save automatically on this device.')}</p>
      </div>
      {current === 'appearance' && <Appearance />}
      <div hidden={!['general', 'models', 'retrieval', 'readiness'].includes(current)}>
        <MiddlewareSettings space={space?.id} catalog={catalog} page={current} openSettings={select} />
      </div>
      <div ref={sync} className="om-sync" hidden={current !== 'sync'}>
        <HubSync catalog={catalog} />
        <Connection open={!!server} sync />
        <a className="om-setup-guide" target="_blank" rel="noreferrer"
          href="https://github.com/Koala-No/VeraFolio/blob/main/docs/sync-setup.md">
          {t('查看同步配置指南', 'Sync setup guide')}
        </a>
      </div>
      {space && <div hidden={current !== 'memory'}>
        <p>{space.subject} · {lessonText(space.id, ui)(space.chapter)}</p>
        {!server && <MemoryEditor space={space} />}
        <DomainSettings space={space} />
      </div>}
      {study && current === 'data' && <DataManagement key={study.space.id} {...study} />}
      {current === 'about' && <figure className="om-about">
        <figcaption>{t('举一隅而以三隅反', 'Adaptive study with your own materials')}</figcaption>
        <p>{t('版本', 'Version')} {version}</p>
        <UpdateControls about />
        <a className="om-setup-guide" href={setupGuide} target="_blank" rel="noreferrer">
          {t('在 GitHub 查看设置指南', 'Setup guide on GitHub')}
        </a>
      </figure>}
    </div>
  </section>
  return <dialog ref={dialog} className="om-settings-dialog" aria-label={label}
    onCancel={event => { event.preventDefault(); close() }}>
    {content}
  </dialog>
}

export function useSettings(catalog: Space[], study?: StudySettings) {
  const { t } = useLanguage()
  const [name, setName] = useState(() => localStorage.getItem(preferenceKey('name')) ?? '')
  const router = useRouter()
  const { settings: settingsPage } = useSearch({ strict: false })
  const opener = useRef<HTMLElement | null>(null)
  function open(element: HTMLElement, page: string) {
    opener.current = element
    void router.navigate({ to: '.', search: prev => ({ ...prev, settings: page }), hash: true, resetScroll: false })
  }
  function close() {
    if (opener.current) router.history.back()
    else void router.navigate({ to: '.', search: prev => ({ ...prev, settings: undefined }), hash: true, replace: true, resetScroll: false })
  }
  useLayoutEffect(() => {
    if (!settingsPage) opener.current?.focus({ preventScroll: true })
  }, [settingsPage])
  const [expanded, setExpanded] = useState(false)
  const avatar = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (settingsPage) return
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return
      if (event.key === ',' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        setExpanded(false)
        open(expanded ? avatar.current! : document.activeElement as HTMLElement, 'general')
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [expanded, settingsPage])
  const personal = t('个人菜单', 'Profile menu')
  const trigger = <>
    {expanded && <Popover className="om-account-menu" anchor={avatar} side="top" onDismiss={() => setExpanded(false)} id="om-profile" role="group" aria-label={personal}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
        const at = buttons.indexOf(event.target as HTMLButtonElement)
        buttons[(at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus()
      }}>
      <div><strong>{name.trim() || t('本机用户','Local learner')}</strong></div>
      {[
        {page:'general', label:t('个人资料','Personal details'), icon:CircleUserRound},
        {page:'appearance', label:t('个性化','Appearance'), icon:Palette},
        {page:'models', label:t('模型与检索','Models and retrieval'), icon:KeyRound},
        {page:'settings', label:t('设置','Settings'), icon:Gear},
        {page:'readiness', label:t('服务状态','Service status'), icon:ListChecks},
        {page:'about', label:t('帮助与关于','Help and about'), icon:Info},
      ].map(({page, label, icon:Icon}) =>
        <button data-initial-focus={page === 'general' ? true : undefined} key={page} type="button" onClick={() => {
          setExpanded(false)
          open(avatar.current!, page === 'settings' ? 'general' : page)
        }}><Icon aria-hidden/>{label}</button>)}
    </Popover>}
    <div className="om-account-row">
      <button type="button" className="om-avatar" ref={avatar} title={personal} aria-label={personal}
        aria-expanded={expanded} aria-controls={expanded ? 'om-profile' : undefined}
        onClick={() => setExpanded(value => !value)}>
        <Avatar name={name}/>{study && <><span>{name.trim() || t('个人资料', 'My profile')}</span><ChevronUp aria-hidden/></>}
      </button>
      <button type="button" className="om-settings-button" title={t('设置', 'Settings')} aria-label={t('设置', 'Settings')}
        aria-haspopup="dialog" aria-expanded={!!settingsPage} aria-controls={settingsPage ? 'om-settings' : undefined} aria-keyshortcuts="Control+, Meta+,"
        onClick={event => open(event.currentTarget, 'general')}>
        <Gear aria-hidden/><span>{t('设置', 'Settings')}</span>
      </button>
    </div>
  </>
  const drawer = settingsPage && <Settings page={settingsPage} study={study} catalog={catalog} close={close} name={name} setName={setName} />
  function configure() {
    open(document.activeElement as HTMLElement, 'models')
  }
  function configureRetrieval(event: React.MouseEvent<HTMLButtonElement>) {
    open(event.currentTarget, 'retrieval')
  }
  return { trigger, drawer, configure, configureRetrieval }
}
