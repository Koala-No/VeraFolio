import { lessonText } from './lessonText'
import { onlineManager, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChartNoAxesCombined, BookOpen, FolderClosed } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { request, type Action, type Citation, type Space, type Workbench } from './api'
import { useSyncBadge } from './syncStatus'
import { diagnostic } from './filePrivacy'
import { localReview, practiceSelection, retainQuestions, server, storageUnavailable, webOrigin } from './storage'
import { sprintReason } from './Sprint'
import { Privacy } from './Privacy'
import { useLanguage } from './language'
import { useSettings } from './Settings'
import { useStudyNavigation, type StudyTask } from './studyNavigation'
import { createSpaceKey } from './SpaceForms'
import { StudyTopbar } from './StudyTopbar'
import { StudySources } from './StudySources'
import { StudyCenter } from './StudyCenter'
import { StudyInsights } from './StudyInsights'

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

export function useIsDesktop() {
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 1100px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1100px)')
    const onChange = () => setDesktop(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  return desktop
}

function isLocalServer(address: string) {
  try {
    const { hostname } = new URL(address)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
  } catch {
    return false
  }
}

type StudyProps = {
  space: Workbench
  catalog: Space[]
  offlineError: Error | null
}

function useStudySession({ space, catalog, offlineError }: StudyProps) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const client = useQueryClient()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  const settings = useSettings(catalog, { space, refreshHistory: () => refreshWorkspace('history') })
  const settingsOpen = !!settings.drawer
  const modes = [
    ['learn_then_test', t('先学后测', 'Learn first')],
    ['direct_test', t('直接测', 'Quiz now')],
    ['practice_one_by_one', t('逐题练', 'Practice')],
  ] as const
  const [sourceRefresh, setSourceRefresh] = useState<'pending' | 'history' | 'materials'>()
  const { task, review, importSources, openTask, closeTask, goStudy, openSource, closeSource } =
    useStudyNavigation(space.id, !!(space.quiz_pending || space.draft || space.sprint))
  const [reviewQueue, setReviewQueue] = useState<string[] | undefined>(task === 'study-plan' ? undefined : [])
  async function refreshWorkspace(change: 'history' | 'materials', document?: string, excluded?: number[], added?: string) {
    // A failed refetch keeps React Query's previous data, including withdrawn passages.
    if (task === 'study-plan') closeTask()
    setSourceRefresh('pending')
    closeSource()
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
    if (importSources) void navigate({ to: '.', search: prev => ({ ...prev, importSources: undefined }), replace: true, resetScroll: false })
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
      void navigate({ to: '/space/$spaceId', params: { spaceId: space.id }, replace: true, resetScroll: false })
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
      return goStudy()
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
      closeSource()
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

  return {
    shared: { t, ui, space, lesson, isDesktop, isPending, mutate, sourceRefresh, setMobilePane },
    layout: {
      previewHost, previewToken, setPreviewToken, syncHost, offline, jumpToCenter, settings,
      mobilePane, setActiveTopPanel, leftCollapsed, rightCollapsed, error, refreshWorkspace, quizDock,
    },
    topbar: {
      backendBadge, modes, creatingSpace, creating, toggleTopPanel, leftCollapsed, setLeftCollapsed,
      navigate, catalog, moreActions, activeTopPanel, setActiveTopPanel, scopeOpen, scopeButton,
      coveredUnits, coverageEntries, readingNavigation, reviewedIndex, position, files,
      sprintOpen, card, sprintBarRef, rightCollapsed, setRightCollapsed, sources,
    },
    sources: {
      showSources, importSources, allowTasks, settings, hasPack, bankPicker, closeSource,
      setReadingChapter, jumpToCenter, cards, openSource, readingNavigation, refreshWorkspace,
      quizDock, setProgressHost, card, position, result, taskOpen, openTask, toolsTitle,
    },
    center: {
      center, task, allowTasks, readingOffset, taskOpen, available, openTask, closeTask, reviewQueue,
      setReviewQueue, quizError, hasPack, review, setBankPicker, readingChapter,
      setReadingChapter, showPack, quizDock, leftCollapsed, progressHost, rightCollapsed,
      sheetHost, setFocusSummary, setRightTab, setRightCollapsed, setScrollTarget, showSources,
      closeSource, reviewed, reviewedIndex, source, setContinuous, readingNavigation, sourceNote,
      result, showPracticeQueue, card, questions, setLeftCollapsed, continuous, showTutor, prefill, jumpToCenter, position, cards, files, showReading,
      settings,
    },
    insights: {
      quizDock, setSheetHost, rightTabs, rightTabRefs, rightTab, setRightTab, onTabKeyDown, stageKey,
      citation, settings, review, card, sourceNote, diagram, result, showSources, mobilePane,
      focusSummary, setFocusSummary, jumpToCenter, showPracticeQueue, deferred, readingMaterials,
      position, cards, sources, setPreviewHost, backendBadge, setSyncHost,
    },
  }
}
export type StudySession = ReturnType<typeof useStudySession>

export function Chapter(props: StudyProps) {
  const { offlineError } = props
  const { shared, layout, topbar, sources, center, insights } = useStudySession(props)
  const { t, space, setMobilePane, sourceRefresh } = shared
  const {
    previewHost, previewToken, setPreviewToken, syncHost, offline, jumpToCenter, settings,
    mobilePane, setActiveTopPanel, leftCollapsed, rightCollapsed, error, refreshWorkspace, quizDock,
  } = layout
  const centerPane = <StudyCenter key="center" shared={shared} center={center} />
  const rightPane = <StudyInsights key="right" shared={shared} insights={insights} />
  return (
    <Privacy value={{
      space: space.id,
      tutorAvailable: space.tutor_available,
      preview: previewHost, previewToken, setPreviewToken,
      sync: syncHost, offline, staleSources: !!sourceRefresh, jumpToCenter,
    }}>
      <StudyTopbar shared={shared} topbar={topbar} />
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

        <StudySources shared={shared} sources={sources} />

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
