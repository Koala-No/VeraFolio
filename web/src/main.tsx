import { fieldRadius } from './fieldRadius'
import { curriculum } from './curriculum.ts'
import { lessonText } from './lessonText'
import { MediaStudy } from './MediaStudy'
import { ExecutionTraceDiagram } from './ExecutionTraceDiagram'
import { InkLayer } from './Ink'
import { onlineManager, QueryClient, QueryClientProvider, useIsMutating, useMutation, useQuery } from '@tanstack/react-query'
import { createRootRoute, createRoute, createRouter, Link, RouterProvider, useLocation } from '@tanstack/react-router'
import {
  ArrowLeft,
  ArrowRight,
  ChartNoAxesCombined,
  ChevronsLeft,
  ChevronsRight,
  BookOpen,
  CalendarCheck,
  ChevronRight,
  LayoutGrid,
  FolderClosed,
  Layers,
  ListChecks,
  NotebookText,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleDashed,
  Ellipsis,
  List,
  PanelRight,
  Plus,
  X,
  Zap,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { AccessDenied, request, type Action, type Citation, type Space, type Workbench } from './api'
import { useSyncBadge } from './syncStatus'
import { Brand, Home } from './Home'
import { Connection } from './Connection'
import { diagnostic } from './filePrivacy'
import { vaultRecovery } from './persistence'
import { Conventions } from './Conventions'
import {
  localDraft,
  localReview,
  practiceSelection,
  profileConflict,
  removeDrafts,
  retainQuestions,
  server,
  storageUnavailable,
  webOrigin,
} from './storage'
import { VisualPractice } from './VisualPractice'
import { KnowledgeFrontier } from './ResearchPanel'
import { useSourceUpdates } from './LinkedSources'
import { Materials, QuestionEntry } from './Materials'
import { ReaderDisplayControls, ReaderPage } from './ReaderDisplay'
import { CitedPage, Figures, locator, QuestionReference, Reading, readingTitle, SourceReview } from './Reading'
import { ReadingNeighbors, ScopeDropdown } from './ReadingNavigation'
import { isQuestionFile } from './markdown'
import { Selectable } from './Selection'
import { Planner } from './Planner'
import { Flashcards } from './Flashcards'
import { Generate } from './Generate'
import { DomainPack, PackPicker } from './packs/DomainPack'
import { packs } from './packs/domain'
import { Summary } from './StudySummary'
import { Quiz } from './Quiz'
import { masteryBadgeClass, masteryLabel, PersonalHistory, ResultsLedger, ResultsReview } from './Results'
import { Practice } from './Practice'
import { Sprint, SprintClock, sprintReason } from './Sprint'
import { Insights } from './Insights'
import { Consent, Tutor, WidgetText } from './Tutor'
import { Privacy } from './Privacy'
import './quiz.css'
import './StudyTasks.css'
import { LanguageProvider, useLanguage } from './language'
import { MemoryEditor, Brief } from './LearnerMemory'
import { useSettings } from './Settings'
import { Updates } from './Updates'

const client = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: 'always' } } })
const root = createRootRoute()
const route = createRoute({
  getParentRoute: () => root,
  path: '/',
  validateSearch: (search: Record<string, unknown>) => ({
    shelf: search.shelf === 'learn' || search.shelf === 'sources' ? search.shelf : undefined,
    source: typeof search.source === 'string' && /^[\w-]+\/pages\/[1-9]\d*$/.test(search.source) ? search.source : undefined,
    space: typeof search.space === 'string' ? search.space : undefined,
  }),
  component: App,
})
// The settings drawer belongs to the current visit, including when a sync reloads this URL.
if (history.state?.settingsPage) {
  const { settingsPage, ...page } = history.state
  history.replaceState(page, '')
}
const router = createRouter({ routeTree: root.addChildren([route]) })

type StudyTask = 'study-tools' | 'study-summary' | 'flashcards' | 'custom-quiz' | 'study-plan'
declare module '@tanstack/react-router' {
  interface HistoryState { studyTask?: StudyTask; importSources?: boolean; settingsPage?: string }
}

const rightTabs = [
  { id: 'evidence', label: ['AI 解析与图解', 'AI Insights'] },
  { id: 'ledger', label: ['掌握进度', 'Mastery'] },
  { id: 'privacy', label: ['记忆与同步', 'Memory & Sync'] },
] as const
type RightTab = (typeof rightTabs)[number]['id']

const mobilePanes = [
  { id: 'left', icon: FolderClosed, short: '资料', label: ['资料与目录', 'Sources'] },
  { id: 'center', icon: BookOpen, short: '学习', label: ['学习主区', 'Study'] },
  { id: 'right', icon: ChartNoAxesCombined, short: '解析', label: ['解析与进度', 'Insights'] },
] as const
type MobilePane = (typeof mobilePanes)[number]['id']

function useIsDesktop() {
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 1100px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1100px)')
    const onChange = () => setDesktop(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  return desktop
}

function ScopeEditor({
  space,
  pending,
  study,
}: {
  space: Workbench
  pending: boolean
  study: (action: Action) => void
}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const [units, setUnits] = useState(() =>
    Object.entries(space.coverage).map(([name, chapters]) => ({ name, chapters: chapters.join('\n') })),
  )
  const [error, setError] = useState('')
  return (
    <details className="om-scope-editor">
      <summary>{t('调整学习范围', 'Edit scope')}</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const coverage = Object.fromEntries(
            units.map(({ name, chapters }) => [
              name.trim(),
              chapters
                .split('\n')
                .map((chapter) => chapter.trim())
                .filter(Boolean),
            ]),
          )
          if (Object.keys(coverage).length !== units.length) {
            setError(t('请为各单元填写不同的名称。', 'Give each unit a different name.'))
            return
          }
          setError('')
          study({ coverage })
        }}
      >
        <p className="om-muted-note">{t(`每行一章，需保留当前章节「${space.chapter}」。章节留空表示暂未覆盖。`, `Enter one chapter per line. Keep “${lesson(space.chapter)}” in scope. Leave a unit blank to exclude it.`)}</p>
        {units.map((unit, i) => (
          <fieldset key={i}>
            <label>
              {t('单元名称', 'Unit name')} {i + 1}
              <input
                required
                maxLength={80}
                pattern=".*\S.*"
                value={unit.name}
                onChange={(e) =>
                  setUnits(units.map((u, j) => (j === i ? { ...unit, name: e.target.value } : u)))
                }
              />
            </label>
            <label>
              {t('所含章节', 'Chapters')} {i + 1}
              <textarea ref={fieldRadius}
                rows={2}
                value={unit.chapters}
                onChange={(e) =>
                  setUnits(units.map((u, j) => (j === i ? { ...unit, chapters: e.target.value } : u)))
                }
              />
            </label>
            {units.length > 1 && (
              <button type="button" onClick={() => setUnits(units.filter((_, j) => i !== j))}>
                {t('移除单元', 'Remove unit')} {i + 1}
              </button>
            )}
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setUnits([...units, { name: '', chapters: '' }])}>
            {t('添加单元', 'Add unit')}
          </button>
          <button className="primary" disabled={pending}>
            {t('保存学习范围', 'Save scope')}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  )
}

const createSpaceKey = ['create-space']

function SpaceCreateForm({ onCancel, initialPack = '', importSources = false }: {
  onCancel?: () => void; initialPack?: string; importSources?: boolean
}) {
  const { t } = useLanguage()
  const navigate = route.useNavigate()
  const [pack, setPack] = useState(initialPack)
  const [subject, setSubject] = useState<string>()
  const [chapter, setChapter] = useState<string>()
  const selected = packs.get(pack)
  const first = selected?.courses[0]
  const defaultChapter = first ? t(...first.title) : t('第一章', 'Chapter 1')
  const create = useMutation({
    mutationKey: createSpaceKey,
    networkMode: 'always',
    mutationFn: (scope: FormData) => {
      const { pack, ...fields } = Object.fromEntries(scope)
      return request<Workbench>('', 'POST', { ...fields, domain: { pack, preset: '', skills: [] } })
    },
    onSuccess: async (space) => {
      client.setQueryData(['space', space.id], space)
      await client.invalidateQueries({ queryKey: ['spaces'] })
    },
  })
  return (
    <form
      className="om-new-space-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (client.isMutating({ mutationKey: createSpaceKey })) return
        const data = new FormData(e.currentTarget)
        if (data.get('chapter') === '') data.set('chapter', defaultChapter)
        create.mutate(data, {
          // A late reply must not redirect someone who has left this space.
          onSuccess: (space) => void navigate({ search: { space: space.id }, state: { importSources } }),
        })
      }}
    >
      <label>
        {t('学科名称', 'Subject')}
        <input name="subject" required maxLength={32} pattern=".*\S.*" value={subject ?? (selected ? t(...selected.name) : '')}
          onChange={e => setSubject(e.target.value)} />
      </label>
      <label>
        {t('当前章节', 'Current chapter')}
        <input name="chapter" maxLength={80} pattern=".*\S.*" value={chapter ?? defaultChapter} placeholder={defaultChapter}
          onChange={e => setChapter(e.target.value)} />
      </label>
      <PackPicker value={pack} change={setPack}/>
      {first && <div role="group" aria-label={t('推荐章节', 'Suggested chapters')} className="flex flex-wrap gap-1">
        {selected!.courses.map(course => <button key={course.id} type="button" onClick={() => setChapter(t(...course.title))}>
          {t(...course.title)}
        </button>)}
      </div>}
      {importSources && <p>{t('创建后将打开资料导入窗口。', 'The import dialog opens after creation.')}</p>}
      <div className="flex flex-wrap gap-2">
        {onCancel && (
          <button type="button" disabled={create.isPending} onClick={onCancel}>
            {t('取消新建', 'Cancel creation')}
          </button>
        )}
        <button className="primary" disabled={create.isPending}>
          {t('创建并进入', 'Create and open')}
        </button>
      </div>
      {create.error && (
        <p role="alert" className="w-full">
          {diagnostic(create.error.message)}
        </p>
      )}
    </form>
  )
}

function isLocalServer(address: string) {
  try {
    const { hostname } = new URL(address)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
  } catch {
    return false
  }
}

function Chapter({
  space,
  catalog,
  offlineError,
}: {
  space: Workbench
  catalog: Space[]
  offlineError: Error | null
}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const navigate = route.useNavigate()
  const isDesktop = useIsDesktop()
  const settings = useSettings(catalog, { space, refreshHistory: () => refreshWorkspace('history') })
  const settingsOpen = !!settings.drawer
  const modes = [
    ['learn_then_test', t('先学后测', 'Learn first')],
    ['direct_test', t('直接测', 'Quiz now')],
    ['practice_one_by_one', t('逐题练', 'Practice')],
  ] as const
  const [sourceRefresh, setSourceRefresh] = useState<'pending' | 'history' | 'materials'>()
  const sourceParam = route.useSearch().source
  const initialSource = sourceParam && '/' + space.id + '/documents/' + sourceParam
  const [review, setReview] = useState<{ path: string; quiz: boolean | 'visual' | 'media' } | undefined>(() =>
    initialSource && !space.quiz_pending && !space.draft && !space.sprint
      ? { path: initialSource, quiz: false } : undefined)
  useEffect(() => {
    if (initialSource && review?.path !== initialSource)
      void navigate({ search: { space: space.id }, replace: true })
  }, [initialSource, review?.path, space.id, navigate])
  const task = useLocation({ select: location => location.state.studyTask })
  const [reviewQueue, setReviewQueue] = useState<string[] | undefined>(task === 'study-plan' ? undefined : [])
  const importSources = useLocation({ select: location => location.state.importSources === true })
  function openTask(studyTask: StudyTask) {
    if (task === studyTask) return jumpToCenter(studyTask)
    void navigate({ search: true, state: { studyTask }, replace: !!task, resetScroll: false })
  }
  function closeTask() {
    if (router.state.location.state.studyTask === task) router.history.back()
  }
  async function refreshWorkspace(change: 'history' | 'materials', document?: string, excluded?: number[], added?: string) {
    // A failed refetch keeps React Query's previous data, including withdrawn passages.
    if (task === 'study-plan') closeTask()
    setSourceRefresh('pending')
    setReview(undefined)
    try {
      await localReview(space.id, null).catch(() => {})
      const quiz = space.paused_quiz
      if (quiz && document) {
        const pages = Object.fromEntries(Object.entries(quiz.pages).filter(
          ([, [source, page]]) => source !== document || (excluded && !excluded.includes(page)),
        ))
        await retainQuestions(space.id, quiz.batch_token, { ...quiz, pages }).catch(() => {})
      }
      await Promise.all([
        change === 'materials' &&
          client.invalidateQueries({ queryKey: ['documents', space.id] }, { throwOnError: true }),
        client.invalidateQueries({ queryKey: ['space', space.id] }, { throwOnError: true }),
      ])
      const refreshed = client.getQueryData<Workbench>(['space', space.id])
      if (quiz && refreshed)
        await retainQuestions(space.id, quiz.batch_token, refreshed.paused_quiz).catch(() => {})
      setSourceRefresh(undefined)
      resetStudy()
      if (added && refreshed && !refreshed.quiz_pending && !refreshed.sprint) {
        const first = refreshed.cards.findIndex(card => card.citation?.document_id === added)
        if (first >= 0) {
          setReadingChapter(true)
          if (first !== refreshed.position) mutate({ position: first })
          jumpToCenter('om-pane-center')
        }
      }
    } catch {
      setSourceRefresh(change)
    }
  }
  const { position, cards, questions } = space
  const readingMaterials = space.material_space && (space.reading_only || cards.length > 0)
  const card = sourceRefresh ? undefined : cards[position]
  const stageKey = space.sprint
    ? 'sprint'
    : space.draft
      ? 'draft'
      : space.result
        ? 'result'
        : space.practice || (!readingMaterials && space.candidate_topics?.length)
          ? 'practice'
          : space.material_space && cards[position]
            ? 'reading'
            : 'walkthrough'
  const defaultTab = stageKey === 'draft' || stageKey === 'walkthrough' || stageKey === 'reading' ? 'evidence' : 'ledger'
  const showPracticeQueue = !readingMaterials && (stageKey === 'practice' || stageKey === 'sprint')
  const result = stageKey === 'result' ? space.result : null
  const showSources = stageKey !== 'sprint' && stageKey !== 'draft'
  const showReading = showSources && !result && !space.practice && !review
  const allowTasks = showSources && !sourceRefresh && !space.quiz_pending
  const toolsTitle = t('学习工具', 'Study tools')
  const [readingChapter, setReadingChapter] = useState(false)
  const [bankPicker, setBankPicker] = useState<HTMLInputElement | null>(null)
  const [continuous, setContinuous] = useState(false)
  const hasPack = !!space.domain.pack && allowTasks && !result && !space.practice && !showPracticeQueue
  const showPack = hasPack && !review && !readingChapter
  const available = {
    'study-tools': allowTasks,
    'study-summary': allowTasks && showReading,
    'custom-quiz': allowTasks && space.material_space && Object.keys(space.quiz_topics).length > 0,
    flashcards: allowTasks,
    'study-plan': allowTasks && !space.practice,
  }
  const taskOpen = !!task && available[task]

  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [activeTopPanel, setActiveTopPanel] = useState<'actions' | 'scope' | 'create' | 'sprint' | null>(null)
  const moreActions = useRef<HTMLButtonElement>(null)
  const scopeButton = useRef<HTMLButtonElement>(null)
  const [rightTab, setRightTab] = useState<RightTab>(defaultTab)
  const [mobilePane, setMobilePane] = useState<MobilePane>(importSources && allowTasks ? 'left' : 'center')
  useEffect(() => {
    if (importSources) void navigate({ search: true, state: {}, replace: true, resetScroll: false })
  }, [importSources, navigate])
  const [progressHost, setProgressHost] = useState<HTMLDivElement | null>(null)
  const [sheetHost, setSheetHost] = useState<HTMLDivElement | null>(null)
  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null)
  const [previewToken, setPreviewToken] = useState<string>()
  const [syncHost, setSyncHost] = useState<HTMLDivElement | null>(null)
  const [online, setOnline] = useState(onlineManager.isOnline())
  useEffect(() => onlineManager.subscribe(setOnline), [])
  const [focusSummary, setFocusSummary] = useState(false)
  const [scrollTarget, setScrollTarget] = useState<string | { focusTools: boolean } | null>(null)
  const nextTarget = useRef<string>(undefined)
  const rightTabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const sprintBarRef = useRef<HTMLElement>(null)
  const prevStage = useRef(stageKey)
  const previousTask = useRef<StudyTask>(undefined)
  const readingOffset = useRef(0)
  const center = useRef<HTMLElement>(null)

  const creatingSpace = activeTopPanel === 'create'
  const creating = useIsMutating({ mutationKey: createSpaceKey }) > 0
  const scopeOpen = activeTopPanel === 'scope'
  const sprintOpen = activeTopPanel === 'sprint'
  const toggleTopPanel = (panel: 'scope' | 'create' | 'sprint') =>
    setActiveTopPanel((current) => (current !== panel ? panel : isDesktop ? null : 'actions'))

  useLayoutEffect(() => {
    if (prevStage.current === stageKey) return
    if (stageKey === 'draft') {
      setMobilePane('center')
      setScrollTarget('om-pane-center')
    } else if (prevStage.current === 'draft' && showReading) {
      setMobilePane('center')
      setScrollTarget({ focusTools: false })
    }
    if (stageKey === 'draft' || prevStage.current === 'draft') setActiveTopPanel(null)
    prevStage.current = stageKey
    setRightTab(defaultTab)
  }, [stageKey, defaultTab, showReading])

  useLayoutEffect(() => {
    const previous = previousTask.current
    previousTask.current = task
    if (previous === 'study-plan') setReviewQueue([])
    if (task && !taskOpen) {
      void navigate({ search: true, replace: true, resetScroll: false })
    } else if (task) {
      setMobilePane('center')
      setScrollTarget(task)
    } else if (previous && allowTasks) {
      setMobilePane('center')
      setScrollTarget(nextTarget.current ?? { focusTools: true })
    }
    nextTarget.current = undefined
  }, [task])

  useLayoutEffect(() => {
    if (!scrollTarget || (!isDesktop && mobilePane !== 'center')) return
    const pane = center.current!
    if (typeof scrollTarget !== 'string') {
      pane.scrollTop = readingOffset.current
      const trigger = isDesktop && !leftCollapsed && scrollTarget.focusTools && document.getElementById('open-study-tools')
      const target = trigger || pane
      target.focus({ preventScroll: true })
    } else if (scrollTarget === task || scrollTarget === 'om-pane-center') {
      pane.scrollTop = 0
      const target = document.getElementById(scrollTarget) ?? pane
      target.focus({ preventScroll: true })
    } else {
      const target = document.getElementById(scrollTarget)
      target?.focus({ preventScroll: true })
      if (target && pane.contains(target)) {
        pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12
      }
    }
    setScrollTarget(null)
  }, [scrollTarget, mobilePane, isDesktop, task, leftCollapsed])

  function jumpToCenter(targetId?: string, event?: React.MouseEvent) {
    setMobilePane('center')
    if (task && targetId !== task) {
      event?.preventDefault()
      nextTarget.current = targetId
      return closeTask()
    }
    if (targetId && (!event || !isDesktop)) {
      event?.preventDefault()
      setScrollTarget(targetId)
    }
  }

  useEffect(() => {
    if (!isDesktop || settingsOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable || target.closest('dialog'))) return
      const key = event.key.toLowerCase()
      if (key === 'b') {
        event.preventDefault()
        setLeftCollapsed((v) => !v)
      } else if (key === 'j') {
        event.preventDefault()
        setRightCollapsed((v) => !v)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isDesktop, settingsOpen])

  const { mutate, isPending, error: studyError, variables, reset: resetStudy } = useMutation({
    mutationKey: ['study', space.id],
    networkMode: 'always',
    onMutate: async (action: Action) => {
      setReview(undefined)
      if (hasPack && 'position' in action) setReadingChapter(true)
      if ('selection' in action) {
        await practiceSelection(space.id, action.practice_token, action.selection).catch(() => {
          throw new Error(t('本机存储不可用。请保留页面并重试。', 'Local storage unavailable. Keep the page open and retry.'))
        })
        return true
      }
    },
    mutationFn: async (action: Action) => {
      const queryKey = ['space', space.id]
      const snapshot = client.getQueryState(queryKey)
      const updated = await request<Workbench>('/' + space.id, 'PATCH', action)
      if ('practice_token' in action && !('hint' in action))
        await practiceSelection(space.id, action.practice_token, null).catch(() => {})
      // A concurrent refresh may have withdrawn passages still present in this reply.
      if (client.getQueryState(queryKey) === snapshot) client.setQueryData(queryKey, updated)
      else await client.invalidateQueries({ queryKey }, { cancelRefetch: false })
      return updated
    },
    onSuccess: (_, action) => {
      if ('position' in action && space.material_space) jumpToCenter('om-current-reading')
      else if (task) jumpToCenter('om-pane-center')
      if ('start_sprint' in action || 'end_sprint' in action || 'study_mode' in action) {
        setActiveTopPanel(null)
        if (!isDesktop && !task && !space.draft) setScrollTarget('om-pane-center')
      }
    },
    onError: (_, action) => {
      if ('start_sprint' in action) void client.invalidateQueries({ queryKey: ['space', space.id] })
    },
  })

  const quizError = studyError && 'generate_quiz' in variables ? studyError : null
  const error = quizError ? null : studyError
  const sources = cards.map(({ citation }) => [citation?.document_id, citation?.page])
  const files = new Map<string, number[]>()
  if (space.material_space && allowTasks) cards.forEach(({ citation }, index) => {
    if (!citation?.document_id) return
    const indices = files.get(citation.document_id)
    if (indices) indices.push(index)
    else files.set(citation.document_id, [index])
  })
  const sections = card?.citation?.document_id ? files.get(card.citation.document_id) : undefined
  const readable = sections && sections.length > 1 && !isQuestionFile(card!.citation!.page_text)
  const expanded = readable && continuous
  const section = readable ? sections.indexOf(position) : -1
  const readingNavigation = {
    cards, pending: isPending,
    select(index: number) {
      setActiveTopPanel(null)
      if (index === position && showReading && !showPack) return jumpToCenter('om-current-reading')
      setMobilePane('center')
      mutate({ position: index })
    },
  }
  const prefill = useRef<(text: string) => void>(null)
  const showTutor = showReading && !space.quiz_pending
  const coverageEntries = Object.entries(space.coverage)
  const coveredUnits = coverageEntries.filter(
    ([, chapters]) => chapters.length > 0 && chapters.every((c) => space.available_chapters?.includes(c)),
  ).length

  function onTabKeyDown(event: React.KeyboardEvent, index: number) {
    const count = rightTabs.length
    let next = -1
    if (event.key === 'ArrowRight') next = (index + 1) % count
    else if (event.key === 'ArrowLeft') next = (index + count - 1) % count
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = count - 1
    if (next < 0) return
    event.preventDefault()
    setRightTab(rightTabs[next].id)
    rightTabRefs.current[next]?.focus()
  }

  const quizDock = isDesktop && stageKey === 'draft'
  const offline = !!offlineError || !online
  const localBadge = useSyncBadge(t)
  const backendBadge = !server
    ? localBadge
    : offline
    ? { label: t('连接异常', 'Disconnected'), tone: 'om-badge om-badge-err' }
    : storageUnavailable
      ? { label: t('临时连接', 'Temporary'), tone: 'om-badge om-badge-warn' }
      : webOrigin && server === webOrigin
        ? { label: t('已连接本站', 'Connected'), tone: 'om-badge om-badge-ok' }
        : isLocalServer(server)
          ? { label: t('本地服务', 'Local server'), tone: 'om-badge om-badge-ok' }
          : { label: t('远端服务', 'Remote server'), tone: 'om-badge om-badge-ok' }

  const source = useQuery({
    queryKey: ['unit', review?.path], queryFn: () => request<Citation>(review!.path),
    enabled: !!review && typeof review.quiz === 'boolean' && showSources && !space.quiz_pending, gcTime: 0,
  })
  const reviewed = review && !review.quiz && source.data?.document_id ? files.get(source.data.document_id) : undefined
  const reviewedIndex = reviewed?.find(index => cards[index].citation!.page === source.data!.page)
  const citation = review && !review.quiz && showSources && !source.error ? source.data :
    (showReading && !showPack) || (space.material_space && space.sprint && !space.practice) ? card?.citation : null
  const diagram = showReading && !showPack && card?.diagram_type === 'circular_queue' ? space.diagram : null
  const deferred = space.sprint && (
    <>
      <h3 className="om-sprint-deferred">{t('本轮未覆盖', 'Outside this round')}</h3>
      {space.sprint.deferred.map(({ topic, reason }) => (
        <p key={topic} className="om-muted-note">
          {lesson(topic)} · {sprintReason(reason, ui)}
        </p>
      ))}
    </>
  )

  const sourceNote = useRef<HTMLDetailsElement>(null)
  const rightPane = (
    <aside key="right" id="om-pane-right" className="om-pane-right" aria-label={t('解析与进度', 'Insights')}>
      {quizDock && <div ref={setSheetHost} className="om-quiz-sheet-host" />}
      <div className="om-right-tabs" role="tablist" aria-label={t('右栏功能切换', 'Review tabs')}>
        {rightTabs.map((tab, idx) => (
          <button
            key={tab.id}
            ref={(el) => {
              rightTabRefs.current[idx] = el
            }}
            id={'om-rtab-' + tab.id}
            type="button"
            role="tab"
            className="om-right-tab"
            tabIndex={rightTab === tab.id ? 0 : -1}
            aria-selected={rightTab === tab.id}
            aria-controls={'om-rpanel-' + tab.id}
            onClick={() => setRightTab(tab.id)}
            onKeyDown={(e) => onTabKeyDown(e, idx)}
          >
            {t(tab.label[0], tab.label[1])}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id="om-rpanel-evidence"
        aria-labelledby="om-rtab-evidence"
        hidden={rightTab !== 'evidence'}
        tabIndex={0}
        className="om-right-body"
      >
        {stageKey === 'draft' ? (
          <p className="om-muted-note">{t('交卷后可查看原文和解析。', 'Sources and explanations are available after submission.')}</p>
        ) : space.quiz_pending ? (
          <div className="om-panel-card">
            <span className="om-section-title">{t('统测尚未交卷', 'Quiz pending')}</span>
            <p className="om-muted-note">{t('交卷前暂不展示原文、解析与交互图示。', 'Sources, explanations and diagrams are hidden until submission.')}</p>
          </div>
        ) : (
          <>
            {citation && citation.passage.trim() && <Insights
              configure={settings.configure}
              key={[space.id, citation.document_id, citation.page, space.position, review?.path, space.conflict?.active].join(':')}
              citation={citation} topicIndex={review || space.material_space ? 0 : space.position + 1}
              topic={review || space.material_space ? '' : card!.topic}
            />}
            {citation && (
              <details key={space.position + ':' + review?.path} ref={sourceNote} className="om-citation">
                <summary>
                  <BookOpen aria-hidden />
                  {t('查看原文出处', 'View source')} · {t(`第 ${citation.page} 页`, `Page ${citation.page}`)}
                  <ChevronDown aria-hidden />
                </summary>
                <p className="om-muted-note">{citation.document_id ? citation.document : lesson(citation.document)}</p>
                <Selectable citation={citation}>
                  <blockquote className="om-cite-quote">
                    <CitedPage citation={citation} />
                  </blockquote>
                </Selectable>
                <Figures citation={citation} />
              </details>
            )}
            {curriculum && diagram && <curriculum.Panel key={space.position}
              diagram={diagram} visible={rightTab === 'evidence'} active={space.conflict?.active} />}
            <ExecutionTraceDiagram key={space.id} space={space.id} />
            {!citation && !diagram && (review?.quiz === 'media' || result || space.practice) && (
              <div className="om-panel-card">
                <span className="om-section-title">{t('原文出处', 'Citation')}</span>
                <p className="om-muted-note">
                  {review?.quiz === 'media'
                    ? t('选择字幕或笔记可定位到对应时间。', 'Select a caption or note to jump to its timestamp.')
                    : result
                      ? t('可在逐题回顾中点击「回到原文」查看各题出处。', 'Choose “View source” when reviewing an answer to see its citation.')
                      : t('提交本题后可在练习卡内查看原文出处。', 'Submit your answer to see its citation.')}
                </p>
              </div>
            )}
          </>
        )}
      </div>

      <div
        role="tabpanel"
        id="om-rpanel-ledger"
        aria-labelledby="om-rtab-ledger"
        hidden={rightTab !== 'ledger'}
        tabIndex={0}
        className="om-right-body"
      >
        {space.conflict && showSources && !result && !sourceRefresh && (
          <div className="om-panel-card om-conflict-notice" role={space.conflict.active ? undefined : 'alert'}>
            <div className="om-section-header">
              <span className="om-section-title">{t('教材约定冲突', 'Textbook conventions conflict')}</span>
              <span className={space.conflict.active ? 'om-badge om-badge-ok' : 'om-badge om-badge-err'}>
                {space.conflict.active ? t('约定已生效', 'Convention applied') : t('相关考点暂停计分', 'Scoring paused for affected topics')}
              </span>
            </div>
            <p className="om-muted-note">
              {space.conflict.active
                ? t('涉及 rear 的题目按生效约定判分。', 'Questions about rear use the active convention.')
                : t('各资料对 rear 的定义不一致。确认生效约定后恢复计分。', 'Sources disagree on the definition of rear. Choose a convention to resume scoring.')}
            </p>
          </div>
        )}
        {sourceRefresh ? null : stageKey === 'draft' ? (
          <div className="om-panel-card">
            <span className="om-section-title">{t('掌握进度', 'Mastery')}</span>
            <p className="om-muted-note">
              {t('交卷后，系统将重放作答记录，更新考点掌握状态与补弱队列。', 'After submission, your attempts update topic mastery and the review queue.')}
            </p>
          </div>
        ) : result ? (
          <ResultsLedger
            space={space}
            result={result}
            pending={isPending}
            study={mutate}
            showPreview={!isDesktop && mobilePane === 'right' && rightTab === 'ledger'}
            autoFocusSummary={focusSummary}
            onSummaryFocused={() => setFocusSummary(false)}
            onJumpToCenter={jumpToCenter}
          />
        ) : showPracticeQueue ? (
          <nav className="om-panel-card om-practice-queue" aria-label={t('单题练习', 'Single-question practice')}>
            <h2>{space.sprint ? t('冲刺队列', 'Sprint queue') : t('本章练习', 'Chapter practice')}</h2>
            {(space.sprint?.covered ?? space.recommendations).map(({ topic, minutes, reason }) => (
              <button
                className="flex-col items-start text-left"
                key={topic}
                disabled={isPending || space.sprint_done.includes(topic)}
                aria-label={t('练习 · ', 'Practice · ') + lesson(topic)}
                onClick={() => {
                  setMobilePane('center')
                  mutate({ practice: topic, round_token: space.practice?.round_token ?? space.id })
                }}
              >
                <span>
                  {lesson(topic)} · {minutes} {t('分钟', 'min')}
                </span>
                <small className="text-[var(--ink-muted)]">
                  {space.sprint_done.includes(topic) ? t('已记录', 'Recorded') : sprintReason(reason, ui)}
                </small>
              </button>
            ))}
            {space.candidate_topics.map((topic) => (
              <button
                key={topic}
                disabled={isPending}
                onClick={() => {
                  setMobilePane('center')
                  mutate({ practice: topic, round_token: space.id })
                }}
              >
                {t('AI 变式 ·', 'AI variant ·')} {lesson(topic)}
              </button>
            ))}
            {space.sprint && space.sprint.review_minutes > 0 && (
              <p className="om-muted-note">{t(`留 ${space.sprint.review_minutes} 分钟复盘。`, `Save ${space.sprint.review_minutes} min for review.`)}</p>
            )}
            {deferred}
          </nav>
        ) : card?.citation && readingMaterials ? (
          <section className="om-panel-card" aria-label={t('学习记录', 'Study history')}>
            <h2>{t('学习记录', 'Study history')}</h2>
            <strong>
              {card.citation.document} · {locator(t, card.citation)}
            </strong>
            <p className="om-muted-note">
              {t('阅读位置 ·', 'Reading position ·')} {t(`第 ${position + 1} / ${cards.length} 张`, `Card ${position + 1} of ${cards.length}`)}
            </p>
            {!space.practice && space.reading_only && <p className="om-muted-note">{t('待补题 · 阅读原文不计入独立复测。', 'Questions needed. Reading the source does not count as an independent retest.')}</p>}
            {!space.reading_only && <p className="om-muted-note">{t('本章已有题目，可选择「直接测」或「逐题练」。', 'Questions available. Choose Quiz now or Practice.')}</p>}
            {deferred}
          </section>
        ) : (
          <div className="om-panel-card">
            <div className="om-section-header">
              <span className="om-section-title">{t('掌握进度', 'Mastery')}</span>
              <span className="om-badge">{t('待测验', 'Quiz pending')}</span>
            </div>
            <p className="om-muted-note">
              {t('交卷后，系统根据有效作答、提示使用情况和题目异议计算考点掌握状态。', 'After submission, mastery reflects valid attempts, hints and disputes.')}
            </p>
            {!space.reading_only && (
              <button
                className="primary self-start"
                disabled={isPending}
                onClick={() => {
                  setMobilePane('center')
                  mutate({ study_mode: 'direct_test' })
                }}
              >
                {t('直接开始本章测验', 'Start chapter quiz')}
              </button>
            )}
          </div>
        )}
        {!space.quiz_pending && !sourceRefresh && !space.practice && space.cards.length>0 &&
          <KnowledgeFrontier space={space.id} key={JSON.stringify([space.id,space.coverage,sources,space.personal_summary?.mastery])}/>}
      </div>

      <div
        role="tabpanel"
        id="om-rpanel-privacy"
        aria-labelledby="om-rtab-privacy"
        hidden={rightTab !== 'privacy'}
        tabIndex={0}
        className="om-right-body"
      >
        {!server && rightTab === 'privacy' && !sourceRefresh && <MemoryEditor space={space} />}
        <Consent space={space} />
        {rightTab === 'privacy' && <div ref={setPreviewHost} className="contents" />}
        <section className="om-panel-card" aria-label={t('后端连接与同步', 'Connection and sync')}>
          <div className="om-section-header">
            <span className="om-section-title">{t('后端连接与同步', 'Connection and sync')}</span>
            <span className={backendBadge.tone}>{backendBadge.label}</span>
          </div>
          {rightTab === 'privacy' && <div ref={setSyncHost} className="contents" />}
          <Connection />
        </section>
      </div>
    </aside>
  )

  const centerPane = (
    <section key="center" id="om-pane-center" className="om-pane-center om-scroll-pane" ref={center}
      onScroll={event => {
        if (!task && allowTasks && event.currentTarget.clientHeight) readingOffset.current = event.currentTarget.scrollTop
      }}
      aria-label={t('学习主区', 'Study')} tabIndex={-1}>
      <ReaderPage>
        {taskOpen && task === 'study-tools' && (
          <section className="study-task" id="study-tools" aria-label={toolsTitle} tabIndex={-1}>
            <header>
              <button onClick={closeTask}><ArrowLeft aria-hidden />{t('返回学习', 'Back to study')}</button>
              <h1>{toolsTitle}</h1>
            </header>
            <div className="study-tools-grid">
              {([
                ['study-summary', NotebookText, t('资料信息汇总', 'Study summary'),
                  t('按大纲整理原文，制作复习播客。', 'Organize passages and make a review podcast.')],
                ['custom-quiz', ListChecks, t('按需组卷', 'Custom quiz'),
                  t('选好章节、考点和题数，开始测验。', 'Pick chapters, topics and a question count.')],
                ['flashcards', Layers, t('生成闪卡', 'Create flashcards'),
                  t('编辑问答卡和填空卡，导出到 Anki。', 'Edit prompts and answers, then export to Anki.')],
                ['study-plan', CalendarCheck, t('错题本与计划', 'Mistakes and plan'),
                  server ? t('按日期复习，查看重做记录。', 'Review due questions and see retry history.')
                    : t('重练错题，在看板和日历里安排复习。', 'Retry mistakes and plan reviews on a board or calendar.')],
              ] as const).map(([id, Icon, name, hint]) => available[id] && (
                <button key={id} aria-labelledby={id + '-name'} aria-describedby={id + '-hint'} onClick={() => openTask(id)}>
                  <Icon aria-hidden />
                  <strong id={id + '-name'}>{name}</strong>
                  <span id={id + '-hint'}>{hint}</span>
                  <ChevronRight aria-hidden />
                </button>
              ))}
            </div>
          </section>
        )}
        {available['study-plan'] && <div className="contents" hidden={taskOpen && task !== 'study-plan'}>
          <Planner key={space.id} space={space.id} queue={task === 'study-plan' ? reviewQueue : null}
            setQueue={queue => {
              if (queue === null) return closeTask()
              setReviewQueue(queue)
              if (task !== 'study-plan') openTask('study-plan')
            }} />
        </div>}
        {available.flashcards && <Flashcards space={space} active={task === 'flashcards'} close={closeTask} />}
        {available['study-summary'] && <Summary space={space} active={task === 'study-summary'} close={closeTask} />}
        {available['custom-quiz'] && <Generate space={space} active={task === 'custom-quiz'} close={closeTask}
          pending={isPending} error={quizError} start={generate_quiz => mutate({ generate_quiz })} />}
        <div className="contents" hidden={taskOpen}>
        {!server && !sourceRefresh && !space.practice && <Brief space={space} />}
        {hasPack && <div className="contents" hidden={!!review}>
          <DomainPack key={space.id + space.domain.pack} space={space} ref={setBankPicker}
            reading={readingChapter} onRead={setReadingChapter} />
        </div>}
        <div className="contents" hidden={showPack}>
        {space.draft && (
          <Quiz
            key={space.draft.batch_token}
            space={space}
            pending={isPending}
            study={mutate}
            progressHost={quizDock && !leftCollapsed ? progressHost : null}
            sheetHost={quizDock && !rightCollapsed ? sheetHost : null}
            onSubmitted={() => {
              setFocusSummary(true)
              setRightTab('ledger')
              if (isDesktop) setRightCollapsed(false)
              else {
                setMobilePane('right')
                setScrollTarget('om-pane-center')
              }
            }}
          />
        )}
        {sourceRefresh && !space.practice ? null : review && showSources ? (
          review.quiz === 'media' ? <MediaStudy key={review.path} path={review.path} close={()=>setReview(undefined)} /> :
          review.quiz === 'visual' ? <VisualPractice key={review.path} space={space.id} path={review.path} close={() => setReview(undefined)} /> :
          <>
            {reviewed && reviewed.length > 1 && reviewedIndex !== undefined && !isQuestionFile(source.data!.page_text) && (
              <button type="button" className="self-start" disabled={isPending} onClick={() => {
                setContinuous(true)
                readingNavigation.select(reviewedIndex)
              }}><BookOpen aria-hidden/>{t('连续阅读', 'Continuous reading')}</button>
            )}
            <SourceReview sourceNote={sourceNote} key={review.path + review.quiz} source={source} quiz={review.quiz}
              close={() => setReview(undefined)}
              renderMarkdown={(unit,body) => <WidgetText space={space} text={body} citation={unit} field="source" />} />
          </>
        ) : result ? (
          <ResultsReview space={space} result={result} pending={isPending} study={mutate} />
        ) : space.practice || showPracticeQueue ? (
          space.practice ? (
            <Practice
              key={space.practice.batch_token}
              card={space.practice}
              space={space}
              pending={isPending}
              study={mutate}
            />
          ) : (
            <article className="om-card" aria-label={t('学习区', 'Study area')}>
              <div className="om-card-header">
                <div>
                  <div className="eyebrow">{t('逐题练 · 待选题', 'Practice · Choose a question')}</div>
                  <h1>{lesson(space.chapter)}</h1>
                </div>
              </div>
              <p>{t('当前考点已核验题池已完成，可选择以下 AI 变式继续练习。', 'You finished the verified questions. Choose an AI variant to keep practicing.')}</p>
              <div className="flex flex-wrap gap-2">
                {space.candidate_topics.map((topic) => (
                  <button
                    key={topic}
                    className="primary"
                    disabled={isPending}
                    onClick={() => mutate({ practice: topic, round_token: space.id })}
                  >
                    {t('开始 AI 变式 ·', 'Start AI variant ·')} {lesson(topic)}
                  </button>
                ))}
              </div>
            </article>
          )
        ) : space.draft ? null : (
          <article className="om-card" aria-label={t('学习区', 'Study area')}
            id={readable ? undefined : 'om-current-reading'} tabIndex={-1}>
            {space.conflict && <Conventions conflict={space.conflict} pending={isPending} study={mutate} />}
            {!card && !questions.length && (
              <div className="om-empty-chapter">
                <BookOpen aria-hidden />
                <h1>{lesson(space.chapter)}</h1>
                <p className="om-muted-note">
                  {space.study_mode === 'learn_then_test' ? t('本章暂无讲解卡', 'No lessons yet') : t('本章暂无题目', 'No questions yet')}
                  {showSources && isDesktop && !leftCollapsed && t('，请从左侧「导入资料」开始。', '. Choose Import materials on the left to start.')}
                </p>
                {showSources && (!isDesktop || leftCollapsed) && (
                  <a href="#om-pane-left" onClick={() => {
                    setLeftCollapsed(false)
                    setMobilePane('left')
                  }}>
                    {t('前往资料', 'Go to Sources')} <ArrowRight aria-hidden />
                  </a>
                )}
              </div>
            )}
            {card && (
              <>
                {expanded && <ReadingNeighbors key={'before-' + card.topic} {...readingNavigation}
                  before indices={sections.slice(0, section)}/>}
                {readable && <div id="om-current-reading" tabIndex={-1} className="om-reading-switch">
                  <span>{card.citation!.document} · {t(`第 ${section + 1} / ${sections.length} 段`, `Section ${section + 1} of ${sections.length}`)}
                    {expanded && <strong>{t('当前追问和批注位置', 'Active for questions and notes')}</strong>}
                  </span>
                  <button type="button" aria-pressed={continuous} onClick={() => {
                    setContinuous(!continuous)
                    setScrollTarget('om-current-reading')
                  }}><BookOpen aria-hidden/>{t('连续阅读', 'Continuous reading')}</button>
                </div>}
                <InkLayer heading={<><h1 aria-live="polite">{space.material_space && card.citation && !space.quiz_pending
                  ? readingTitle(t, card.citation) : lesson(card.title)}</h1><ReaderDisplayControls /></>}
                  citation={space.quiz_pending ? undefined : card.citation}>
                  <WidgetText text={lesson(card.body)} space={space} onPrompt={showTutor ? text => prefill.current!(text) : undefined}
                    citation={space.quiz_pending ? undefined : card.citation} field={space.material_space ? 'source' : 'body'} />
                </InkLayer>
                {card.citation && !space.quiz_pending && <Figures citation={card.citation} />}
                {card.citation && !space.quiz_pending && <QuestionReference citation={card.citation} />}
                {card.comparison ? (
                  <table className="comparison">
                    <caption>{lesson(card.formula)}</caption>
                    <thead>
                      <tr>
                        <th>{t('结构', 'Structure')}</th>
                        <th>{t('规则', 'Rule')}</th>
                        <th>{t('取出顺序', 'Removal order')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {card.comparison.map(([name, rule, order]) => (
                        <tr key={name}>
                          <th scope="row">{lesson(name)}</th>
                          <td>{lesson(rule)}</td>
                          <td>
                            {[...order].map((letter) => (
                              <span key={letter}>{letter}</span>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  card.formula && (
                    <Selectable citation={space.quiz_pending ? undefined : card.citation} field="formula">
                      <section className="formula" aria-label={t('公式', 'Formula')} tabIndex={0}>
                        {card.formula}
                      </section>
                    </Selectable>
                  )
                )}
                {expanded && <ReadingNeighbors key={'after-' + card.topic} {...readingNavigation}
                  indices={sections.slice(section + 1)}/>}
                {expanded && <button type="button" className="om-return-to-section" onClick={() => jumpToCenter('om-current-reading')}>
                  <ChevronUp aria-hidden/>{t('回到当前段', 'Return to active section')} · {readingTitle(t, card.citation!)}
                </button>}
                {card.citation && (
                  <Reading
                    key={card.topic + '-' + space.conflict?.active}
                    sourceNote={sourceNote}
                    citation={card.citation}
                    url={space.material_space ? undefined : `/${space.id}/steps/${position}`}
                  />
                )}
                {space.quiz_pending && (
                  <button
                    className="primary self-start"
                    disabled={isPending}
                    onClick={() => mutate({ study_mode: 'direct_test' })}
                  >
                    {t('继续本章测验', 'Resume chapter quiz')}
                  </button>
                )}
                {space.material_space && card.citation && !space.quiz_pending && !space.sprint && (
                  <QuestionEntry key={card.citation.document_id + '-' + card.citation.page}
                    space={space.id} citation={card.citation} topics={card.topics ?? []} />
                )}
                {space.material_space && !space.quiz_pending && !space.practice && !space.sprint && (
                  space.candidate_topics.includes(card.topic) ? (
                    <button
                      autoFocus
                      className="self-start"
                      disabled={isPending}
                      onClick={() => mutate({ practice: card.topic, round_token: space.id })}
                    >
                      {t('继续本页练习', 'Resume practice')}
                    </button>
                  ) : (
                    server && space.tutor_available && <Tutor key={card.topic} space={space} topic={card.topic} />
                  )
                )}
                {!isDesktop && !space.reading_only && !space.quiz_pending && !space.sprint && position < cards.length - 1 && (
                  <button className="self-start" disabled={isPending} onClick={() => mutate({ study_mode: 'direct_test' })}>
                    {t('直接开始本章测验', 'Start chapter quiz')} <ArrowRight aria-hidden />
                  </button>
                )}
                <nav className="om-card-footer" aria-label={t('讲解卡', 'Lesson cards')}>
                  <button
                    disabled={isPending || position === 0}
                    onClick={() => mutate({ position: position - 1 })}
                  >
                    <ArrowLeft aria-hidden />
                    {t('上一张', 'Previous')}
                  </button>
                  <div className="om-reading-progress">
                    <progress aria-label={t('阅读进度', 'Reading progress')} max={cards.length} value={position + 1} />
                    <span>{files.size > 1 && t('全章 · ', 'Chapter · ')}{t(`第 ${position + 1} / ${cards.length} 张`, `Card ${position + 1} of ${cards.length}`)}</span>
                  </div>
                  {position < cards.length - 1 ? (
                    <button
                      disabled={isPending}
                      className="primary"
                      onClick={() => mutate({ position: position + 1 })}
                    >
                      {t('下一张', 'Next')}
                      <ArrowRight aria-hidden />
                    </button>
                  ) : space.reading_only || space.quiz_pending ? (
                    <span className="eyebrow">{t('已到最后一张', 'Last card')}</span>
                  ) : (
                    <button
                      disabled={isPending}
                      className="primary"
                      onClick={() => mutate({ confirm_walkthrough: true })}
                    >
                      {t('学完本章，开始测验', 'Finish chapter and start quiz')}
                    </button>
                  )}
                </nav>
              </>
            )}
          </article>
        )}
        {!sourceRefresh && showReading && !space.quiz_pending && (
          <PersonalHistory space={space} pending={isPending} study={mutate} />
        )}
        {showTutor && (
          <div className="om-card">
            {expanded && <p className="om-muted-note">{t('追问位置', 'Ask about')} · {readingTitle(t, card!.citation!)}</p>}
            <Tutor space={space} prefill={prefill} configure={settings.configure} />
          </div>
        )}
        </div>
        </div>
      </ReaderPage>
    </section>
  )

  const title = space.subject + ' · ' + lesson(space.chapter)
  const status = <span className={'om-sync-badge ' + backendBadge.tone} aria-live="polite">{backendBadge.label}</span>
  const syncFailed = backendBadge.tone === 'om-badge om-badge-err'
  const modePicker = (
    <div className="om-segmented" role="group" aria-label={t('学习模式', 'Study mode')}>
      {modes.map(([mode, label]) => (
        <button
          type="button"
          key={mode}
          aria-label={label}
          aria-pressed={mode === space.study_mode}
          disabled={isPending || !!space.sprint || (space.material_space && space.quiz_pending && mode !== 'direct_test')}
          onClick={() => {
            setMobilePane('center')
            mutate({ study_mode: mode })
          }}
        >
          {label}
        </button>
      ))}
    </div>
  )
  const addLabel = creatingSpace ? t('取消新建', 'Cancel creation') : t('新建空间', 'New space')
  const addSpace = (
    <button
      type="button"
      className="om-space-add"
      aria-label={addLabel}
      title={addLabel}
      disabled={creating}
      aria-expanded={creatingSpace}
      onClick={() => toggleTopPanel('create')}
    >
      {creatingSpace ? <X aria-hidden /> : <Plus aria-hidden />}
      {!isDesktop && addLabel}
    </button>
  )
  const spaceBar = (
    <div className="om-topbar-left">
      <div className="om-home-row">
        <Link to="/" search={{}} aria-label={t('返回首页', 'Back to home')} className="vf-to-home">
          <Brand /><span>{t('首页', 'Home')}</span>
        </Link>
        <button
          type="button"
          className="om-icon-btn om-desktop-only"
          aria-label={t('折叠左栏', 'Toggle sources')}
          aria-expanded={!leftCollapsed}
          aria-controls="om-pane-left"
          title={t('折叠/展开左栏 (Ctrl+B)', 'Toggle sources (Ctrl+B)')}
          onClick={() => setLeftCollapsed((v) => !v)}
        >
          {leftCollapsed ? <ChevronsRight aria-hidden /> : <ChevronsLeft aria-hidden />}
        </button>
      </div>
      <div className="om-space-wrap">
        <Link to="/" search={{shelf: sourceParam ? 'sources' : 'learn'}} className="vf-to-library">
          <ArrowLeft aria-hidden />{sourceParam ? t('我的资料', 'Sources') : t('学习空间', 'Spaces')}
        </Link>
        <select
          className="om-space-select"
          aria-label={t('切换学习空间', 'Switch space')}
          title={title}
          disabled={creating}
          value={space.id}
          onChange={(e) => void navigate({ search: { space: e.target.value } })}
        >
          {catalog.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id === space.id && space.domain.pack && t(...packs.get(space.domain.pack)!.name) + ' · '}
              {item.subject} · {lessonText(item.id, ui)(item.chapter)}
            </option>
          ))}
        </select>
        {!isDesktop ? (
          <button
            ref={moreActions}
            className="om-icon-btn"
            aria-label={t('更多学习操作', 'More study actions')}
            aria-expanded={!!activeTopPanel}
            aria-controls="om-study-actions"
            onClick={() => setActiveTopPanel(activeTopPanel ? null : 'actions')}
          >
            {activeTopPanel ? <X aria-hidden /> : <Ellipsis aria-hidden />}
          </button>
        ) : addSpace}
      </div>
    </div>
  )

  return (
    <Privacy value={{
      space: space.id,
      tutorAvailable: space.tutor_available,
      preview: previewHost, previewToken, setPreviewToken,
      sync: syncHost, offline, staleSources: !!sourceRefresh, jumpToCenter,
    }}>
      {settingsOpen && (
        <header className="om-settings-banner">
          <Brand />
          <span className="om-current-space" title={title}>{title}</span>
          {status}
        </header>
      )}
      <div className="om-topbar-wrap" hidden={settingsOpen} onKeyDown={event => {
        if (activeTopPanel && (!isDesktop || scopeOpen) && event.key === 'Escape') {
          setActiveTopPanel(null)
          const button = isDesktop ? scopeButton : moreActions
          button.current!.focus({ preventScroll: true })
        }
      }}>
        <div className="om-topbar">
          {isDesktop && spaceBar}
          <header className="om-topbar-banner">
            {!isDesktop && spaceBar}
            {!isDesktop && syncFailed && <div className="om-sync-error">{status}</div>}
            <div id="om-study-actions" className={isDesktop ? 'om-topbar-row' : 'om-study-actions'} hidden={!isDesktop && !activeTopPanel}>
              {!isDesktop && modePicker}
              <div className="om-topbar-center">
                <button
                  type="button"
                  className="om-scope-trigger"
                  ref={scopeButton}
                  aria-controls={scopeOpen ? 'om-scope-panel' : undefined}
                  disabled={creating}
                  aria-expanded={scopeOpen}
                  onClick={() => toggleTopPanel('scope')}
                >
                  <span className="om-scope-label">{t('当前范围', 'Scope')}</span>
                  <span className="sr-only">
                    {space.subject} · {lesson(space.chapter)}
                  </span>
                  <span className="om-scope-count">
                    {coveredUnits}/{coverageEntries.length} <span>{t('单元', coverageEntries.length === 1 ? 'unit' : 'units')}</span>
                  </span>
                  {space.sprint && (
                    <span className="om-badge om-badge-warn">
                      {space.sprint.brief
                        ? t('单卡', 'One card')
                        : space.sprint.minutes
                          ? space.sprint.minutes + t(' 分钟', ' min')
                          : t('冲刺', 'Sprint')}
                    </span>
                  )}
                  {scopeOpen ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
                </button>
              </div>

              {scopeOpen && (
                <ScopeDropdown {...readingNavigation} trigger={scopeButton} position={reviewedIndex ?? position} files={files}
                  dismiss={() => setActiveTopPanel(panel => panel === 'scope' ? (isDesktop ? null : 'actions') : panel)}>
                  {space.quiz_pending && <p className="om-muted-note">{t('交卷后可切换资料和调整范围。', 'Submit the quiz to switch documents or edit the scope.')}</p>}
                  <ul className="om-coverage" aria-label={t('学科覆盖范围', 'Subject coverage')}>
                    {coverageEntries.map(([name, chapters]) => {
                      const count = chapters.filter((c) => space.available_chapters?.includes(c)).length
                      const complete = count > 0 && count === chapters.length
                      return (
                        <li key={name} className={complete ? 'included' : ''}>
                          {complete ? <CircleCheck aria-hidden /> : <CircleDashed aria-hidden />}
                          <span className="shrink-0">
                            {complete ? t('已覆盖', 'Covered') : count ? t('部分覆盖', 'Partial') : t('未覆盖', 'Uncovered')}
                          </span>
                          <span>
                            {lesson(name)}
                            {chapters.length ? ' · ' + chapters.map(lesson).join(t('、', ', ')) : ''}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                  {!space.sprint && !space.quiz_pending && (
                    <ScopeEditor
                      key={JSON.stringify(space.coverage)}
                      space={space}
                      pending={isPending}
                      study={mutate}
                    />
                  )}
                </ScopeDropdown>
              )}

              <div className="om-topbar-right">
                {isDesktop && modePicker}
                <button
                  type="button"
                  className="om-sprint-btn"
                  title={t('10 分钟冲刺', '10 min sprint')}
                  aria-pressed={!!space.sprint || sprintOpen}
                  disabled={creating || isPending || (space.material_space && space.quiz_pending) || (space.reading_only && !card && !space.sprint)}
                  onClick={() => {
                    if (space.sprint) {
                      setActiveTopPanel(null)
                      setMobilePane('center')
                      sprintBarRef.current?.focus()
                      sprintBarRef.current?.scrollIntoView({ block: 'nearest' })
                    } else {
                      toggleTopPanel('sprint')
                    }
                  }}
                >
                  <Zap aria-hidden />
                  <span className="om-sprint-label">
                    {space.sprint
                      ? space.sprint.brief
                        ? t('冲刺中 · 单卡', 'Sprint · One card')
                        : space.sprint.minutes
                          ? t('冲刺中 · ', 'Sprint · ') + space.sprint.minutes + t(' 分钟', ' min')
                          : t('冲刺中', 'In sprint')
                      : t('10 分钟冲刺', '10 min sprint')}
                  </span>
                </button>
                {!isDesktop && addSpace}
                {!isDesktop && <span className="om-current-space">{title}</span>}
                {(isDesktop ? syncFailed || !server || server !== webOrigin : !syncFailed) && status}
                <button
                  type="button"
                  className="om-icon-btn om-desktop-only"
                  aria-label={t('折叠右栏', 'Toggle review')}
                  aria-expanded={!rightCollapsed}
                  aria-controls="om-pane-right"
                  title={t('折叠/展开右栏 (Ctrl+J)', 'Toggle review (Ctrl+J)')}
                  onClick={() => setRightCollapsed((v) => !v)}
                >
                  <PanelRight aria-hidden />
                </button>
              </div>
            </div>
          </header>
        </div>

        {creatingSpace && (
          <div className="om-inline-bar" role="region" aria-label={t('新建学习空间', 'Create a space')}>
            <div className="om-inline-bar-inner">
              <SpaceCreateForm onCancel={() => setActiveTopPanel(null)} />
            </div>
          </div>
        )}

        {space.sprint ? (
          <section className="om-sprint-active" aria-label={t('冲刺状态', 'Sprint status')} ref={sprintBarRef} tabIndex={-1}>
            <div className="om-sprint-active-meta">
              <strong>
                {space.sprint.brief
                  ? t('单卡练习', 'One card')
                  : space.sprint.minutes
                    ? t('冲刺中 · ', 'Sprint · ') + space.sprint.minutes + t(' 分钟', ' min')
                    : t('按优先级冲刺', 'Priority sprint')}
              </strong>
              {space.sprint.minutes && <SprintClock space={space} />}
              <span>{t('原进度已保留，时间到后不会自动交卷。', 'Progress saved. The timer will not submit your work.')}</span>
            </div>
            <button
              disabled={isPending}
              onClick={() => {
                setMobilePane('center')
                mutate({ end_sprint: true })
              }}
            >
              {t('退出冲刺', 'Exit sprint')}
            </button>
          </section>
        ) : (
          sprintOpen && !sourceRefresh &&
          (!space.reading_only || card) && (
            <div className="om-inline-bar">
              <div className="om-inline-bar-inner">
                <Sprint
                  key={JSON.stringify([space.coverage, sources])}
                  space={space}
                  study={(action) => {
                    if ('start_sprint' in action) setMobilePane('center')
                    mutate(action)
                  }}
                  pending={isPending}
                />
              </div>
            </div>
          )
        )}
      </div>

      {settings.drawer}
      <div className="om-mobile-switcher" role="group" aria-label={t('工作区切换', 'Workbench panes')}>
        {mobilePanes.map((pane) => (
          <button
            key={pane.id}
            type="button"
            className="om-mobile-pane-btn"
            aria-label={t(pane.label[0], pane.label[1])}
            aria-controls={'om-pane-' + pane.id}
            aria-pressed={mobilePane === pane.id}
            onClick={() => {
              setActiveTopPanel(null)
              setMobilePane(pane.id)
            }}
          >
            <pane.icon aria-hidden /> {t(pane.short, pane.label[1])}
          </button>
        ))}
      </div>

      <main
        className="om-workspace"
        data-left-collapsed={leftCollapsed}
        data-right-collapsed={rightCollapsed}
        data-mobile-pane={mobilePane}
      >
        {(sourceRefresh || offlineError || error) && (
          <div className="om-workspace-alerts">
            {sourceRefresh === 'pending' ? (
              <p role="status" className="om-offline-alert">{t('正在刷新学习内容…', 'Refreshing study materials…')}</p>
            ) : sourceRefresh ? (
              <div role="alert" className="om-offline-alert">
                {sourceRefresh === 'history' ? t('学习记录已删除', 'History deleted') : t('资料已变更', 'Materials updated')}{t('，暂时无法刷新学习内容。', '. Unable to refresh the study view.')}
                <button onClick={() => refreshWorkspace(sourceRefresh)}>{t('重试刷新', 'Retry refresh')}</button>
              </div>
            ) : offlineError && (
              <p role="alert" className="om-offline-alert">
                {t('离线作答中，连接恢复后可重试保存。', 'Working offline. Retry saving when reconnected.')}
              </p>
            )}
            {error && (
              <p role="alert" className="om-offline-alert om-error-alert">
                {diagnostic(error.message)}
              </p>
            )}
          </div>
        )}

        <aside id="om-pane-left" className="om-pane-left" aria-label={t('资料与目录', 'Sources')} tabIndex={-1}>
          <div className="om-source-scroll">
            {showSources ? (
              <section className="om-pane-section">
                <Materials workbench={space} openOnMount={importSources && allowTasks} configureRetrieval={settings.configureRetrieval}
                  openBank={hasPack && !server && bankPicker ? () => {
                    flushSync(() => {
                      setReview(undefined)
                      setReadingChapter(false)
                      jumpToCenter('om-pane-center')
                    })
                    bankPicker.click()
                  } : undefined}
                  open={(doc, page, quiz) => {
                    const index = cards.findIndex(card => card.citation?.document_id === doc && card.citation.page === page)
                    setMobilePane('center')
                    if (quiz === 'media' || quiz === 'visual' || index < 0 || (quiz && (space.reading_only || server))) {
                      const part = quiz === 'media' ? 'media' : 'pages/' + page
                      setReview({ path: `/${space.id}/documents/${doc}/${part}`, quiz })
                      jumpToCenter('om-pane-center')
                    } else if (quiz) mutate({ quiz_document: doc })
                    else readingNavigation.select(index)
                  }} refresh={(doc, pages, added) => refreshWorkspace('materials', doc, pages, added)} />
              </section>
            ) : (
              <section className="om-pane-section">
                {quizDock ? <div ref={setProgressHost} /> : space.draft ? (
                  <>
                    <p className="om-muted-note">{t('交卷后可查看学习资料。', 'Materials are available after submission.')}</p>
                    <button onClick={() => jumpToCenter('om-pane-center')}>
                      <ArrowLeft aria-hidden /> {t('返回测验', 'Return to quiz')}
                    </button>
                  </>
                ) : <p className="om-muted-note">{t('冲刺进行中，可专注于当前优先任务。', 'Sprint in progress. Focus on your priorities.')}</p>}
              </section>
            )}
            {showSources && card && (
              <section className="om-pane-section">
                <div className="om-section-header">
                  <h2 className="om-section-title">
                    <List aria-hidden />
                    {t('本章目录', 'Chapter outline')}
                  </h2>
                  <span className="om-muted-note">{cards.length} {t('个考点', cards.length === 1 ? 'topic' : 'topics')}</span>
                </div>
                <nav className="om-outline" aria-label={t('本章目录', 'Chapter outline')}>
                  {cards.map(({ topic, citation }, index) => {
                    const masteryState = space.result?.summary.mastery[topic]
                    const badge = masteryState
                      ? { label: masteryLabel(t, masteryState), tone: masteryBadgeClass(masteryState) }
                      : space.material_space && space.candidate_topics.includes(topic)
                        ? { label: t('待练习', 'Practice due'), tone: 'om-badge om-badge-accent' }
                        : index === position && !space.practice && !space.quiz_pending
                          ? { label: t('阅读中', 'Reading'), tone: 'om-badge om-badge-accent' }
                          : null
                    return (
                      <button
                        key={topic}
                        className="om-topic-btn"
                        disabled={isPending}
                        aria-current={position === index ? 'step' : undefined}
                        onClick={() => readingNavigation.select(index)}
                      >
                        <span className="grow min-w-0">{space.material_space && citation && !space.quiz_pending
                          ? readingTitle(t, citation) : lesson(topic)}</span>
                        {badge && <span className={badge.tone + ' om-topic-badge'}>{badge.label}</span>}
                      </button>
                    )
                  })}
                </nav>
              </section>
            )}
            {!sourceRefresh && !card && result && (
              <section className="om-pane-section">
                <div className="om-section-header">
                  <h2 className="om-section-title">
                    <List aria-hidden />
                    {t('本章考点', 'Chapter topics')}
                  </h2>
                  <span className="om-muted-note">{result.attempts.length} {t('个考点', result.attempts.length === 1 ? 'topic' : 'topics')}</span>
                </div>
                <nav className="om-outline" aria-label={t('本章考点', 'Chapter topics')}>
                  {result.attempts.map(({ topic, question_id }) => {
                    const state = result.summary.mastery[topic]
                    const label = (
                      <>
                        <span className="grow min-w-0">{lesson(topic)}</span>
                        {state && (
                          <span className={masteryBadgeClass(state) + ' om-topic-badge'}>
                            {masteryLabel(t, state)}
                          </span>
                        )}
                      </>
                    )
                    return space.practice ? (
                      <div key={question_id} className="om-topic-row">{label}</div>
                    ) : (
                      <a
                        key={question_id}
                        href={'#' + question_id}
                        className="om-topic-btn"
                        onClick={(event) => jumpToCenter(question_id, event)}
                      >
                        {label}
                      </a>
                    )
                  })}
                </nav>
              </section>
            )}
          </div>
          <footer className="om-pane-footer">
            {allowTasks && (
              <button className="om-study-action" id="open-study-tools" aria-controls="om-pane-center"
                aria-current={taskOpen ? 'page' : undefined} onClick={() => openTask('study-tools')}>
                <LayoutGrid aria-hidden />{toolsTitle}<ChevronRight aria-hidden />
              </button>
            )}
            {settings.trigger}
          </footer>
        </aside>

        {/* Shift+Tab from the first question must reach the docked answer sheet. */}
        {quizDock ? (
          <>
            {rightPane}
            {centerPane}
          </>
        ) : (
          <>
            {centerPane}
            {rightPane}
          </>
        )}
      </main>
    </Privacy>
  )
}

function App() {
  const { t } = useLanguage()
  const [ready, setReady] = useState(!storageUnavailable)
  if (!ready)
    return (
      <main className="om-standalone overflow-y-auto">
        <h1>{t('连接 VeraFolio · 知隅', 'Connect to VeraFolio')}</h1>
        <p role="alert">{profileConflict
          ? t('无法读取本机连接设置。发现多份连接设置，请分别备份两份配置和草稿，确认要保留的配置后重试。',
            'Cannot read connection settings. Back up both profiles and their drafts. Confirm which profile to keep before retrying.')
          : t('无法读取本机连接设置。可以使用本机资料库，或临时连接服务器。', 'Cannot read connection settings. Use local storage or connect temporarily.')}</p>
        <button type="button" onClick={() => setReady(true)}>{t('打开本地独立模式', 'Use standalone mode')}</button>
        <Connection onReady={() => setReady(true)} />
      </main>
    )
  return (
    <>
      {storageUnavailable && server && (
        <p className="om-temp-banner wrap-anywhere">
          {t(`本次临时连接 ${server}，请在离开前确认作答已保存。`, `Temporary connection to ${server}. Check that your work is saved before leaving.`)}
        </p>
      )}
      <Updates><Workspace /></Updates>
    </>
  )
}

function Workspace() {
  useSourceUpdates()
  const { t } = useLanguage()
  const catalog = useQuery({
    queryKey: ['spaces'],
    queryFn: async () => {
      const spaces = await request<Space[]>('')
      const ids = new Set(spaces.map(({ id }) => id))
      await removeDrafts((id) => !ids.has(id)).catch(() => {})
      return spaces
    },
  })
  const navigate = route.useNavigate()
  const desktop = useIsDesktop()
  const {space: selected, shelf} = route.useSearch()
  const fallbackId = selected ?? catalog.data?.[0]?.id ?? curriculum?.id
  const home = !selected && (shelf || !curriculum || catalog.data?.length === 0)
  const id = selected ? catalog.data?.find((item) => item.id === selected)?.id : catalog.data?.[0]?.id
  const study = useQuery({
    queryKey: ['space', id ?? fallbackId],
    queryFn: () => request<Workbench>('/' + id),
    enabled: !home && !!id,
    gcTime: 0,
  })
  const error = catalog.error ?? study.error
  useEffect(() => {
    if (!study.data || study.error) return
    if (!catalog.data) void catalog.refetch()
    void localReview(study.data.id, study.data).catch(() => {})
  }, [study.data, study.error, catalog.data, catalog.refetch])
  const offline = useQuery({
    queryKey: ['offline', selected],
    gcTime: 0,
    enabled: !!server && !!error && !(error instanceof AccessDenied) && !study.data,
    queryFn: async () => fallbackId ? (await localReview(fallbackId)) ?? (await localDraft(fallbackId))?.space ?? null : null,
  })
  if (offline.isLoading)
    return (
      <p role="status" className="om-status-screen">
        {t('正在恢复本机草稿…', 'Restoring local draft…')}
      </p>
    )
  const space = error instanceof AccessDenied ? undefined : study.data ?? (error && offline.data)
  if (home && !catalog.error && catalog.data)
    return <Home catalog={catalog.data} desktop={desktop}
      form={(pack, importing) => <SpaceCreateForm key={pack} initialPack={pack} importSources={importing} />}
      page={shelf ?? 'home'} visitShelf={page => void navigate({search: {shelf: page === 'home' ? undefined : page}})}
      open={(space, source, action) => void navigate({ search: { space, source },
        state: { importSources: action === 'import', studyTask: action === 'review' ? 'study-plan' : undefined } })} />
  if ((error && !space) || (catalog.data && !id)) {
    const localFailure = !!error && !server
    return (
      <main className="om-standalone overflow-y-auto">
        {localFailure ? <>
          <div role="alert" className="grid gap-2">
            <h1>{t('无法打开本机资料库', 'Cannot open the local vault')}</h1>
            <p className="font-normal text-(--ink-primary)">{vaultRecovery(error, t)}</p>
          </div>
          <button type="button" className="primary self-start" onClick={() => location.reload()}>{t('重试', 'Retry')}</button>
        </> : (
          <p role="alert">
            {error instanceof AccessDenied
              ? t('访问令牌无效，请检查 VERAFOLIO_ACCESS_TOKEN。', 'Invalid access token. Check VERAFOLIO_ACCESS_TOKEN.')
              : error
                ? t('无法打开学习空间，请检查连接后重试。', 'Cannot open the space. Check your connection and retry.')
                : t('学习空间不存在', 'Space not found')}
          </p>
        )}
        <Connection open={!!server && !!error} />
        {(!localFailure || selected) && <a className="inline-flex items-center underline" href="/">
          {t('返回学习空间', 'Back to spaces')}
        </a>}
      </main>
    )
  }
  if (!space)
    return (
      <p role="status" className="om-status-screen">
        {t('正在打开学习空间…', 'Opening space…')}
      </p>
    )
  return <Chapter key={space.id} space={space} catalog={catalog.data ?? [space]} offlineError={error} />
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <LanguageProvider><RouterProvider router={router} /></LanguageProvider>
  </QueryClientProvider>,
)

if (import.meta.env.PROD && webOrigin && !server && window.isSecureContext && 'serviceWorker' in navigator) {
  function installOffline() {
    if (navigator.onLine) void navigator.serviceWorker.register('/offline.js', { updateViaCache: 'none' })
      .catch(error => {
        if (!(error instanceof DOMException || error instanceof TypeError)) throw error
        console.warn('Offline installation failed. Retrying when back online.')
      })
  }
  installOffline()
  window.addEventListener('online', installOffline)
}
