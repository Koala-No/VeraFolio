import { useEffect } from 'react'
import { useMatches, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router'
import type { RouterHistory } from '@tanstack/react-router'

const tools = ['study-summary', 'flashcards', 'custom-quiz', 'study-plan'] as const
export type Tool = typeof tools[number]
export type StudyTask = 'study-tools' | Tool
export function isTool(name: string): name is Tool {
  return tools.some(tool => tool === name)
}

const visits = new Map<number, string>()
export function observeVisits(history: RouterHistory) {
  // Only pop to a known parent. Opening a deep link starts a fresh stack.
  // A reload keeps the browser stack but clears our in-memory parent lookup.
  const current = window.navigation?.currentEntry
  const index = history.location.state.__TSR_index
  if (current && index > 0) {
    const entries = window.navigation.entries()
    for (let offset = 1; offset <= Math.min(index, current.index); offset++) {
      const url = entries[current.index - offset]?.url
      if (!url) break
      const previous = new URL(url)
      visits.set(index - offset, previous.pathname + previous.search)
    }
  }
  const record = () => visits.set(history.location.state.__TSR_index, history.location.pathname + history.location.search)
  record()
  history.subscribe(record)
}

export function backToHome(history: RouterHistory) {
  if (visits.get(history.location.state.__TSR_index - 1) !== import.meta.env.BASE_URL) return false
  history.back()
  return true
}

export function useStudyNavigation(spaceId: string, locked: boolean) {
  const router = useRouter()
  const navigate = useNavigate()
  const { docId, tool } = useParams({ strict: false })
  const { page = 1, view, importSources } = useSearch({ strict: false })
  const toolList = useMatches({ select: matches => matches.at(-1)?.fullPath === '/space/$spaceId/tools/' })
  const task: StudyTask | undefined = toolList ? 'study-tools' : tool && isTool(tool) ? tool : undefined
  const quiz: boolean | 'media' | 'visual' = view === 'media' || view === 'visual' ? view : view === 'quiz'
  const review = docId && !locked
    ? { path: `/${spaceId}/documents/${docId}/${view === 'media' ? 'media' : 'pages/' + page}`, quiz } : undefined

  function goStudy() {
    const parent = router.buildLocation({ to: '/space/$spaceId', params: { spaceId } }).publicHref
    const index = router.history.location.state.__TSR_index
    if (visits.get(index - 1) === parent) return router.history.back()
    if (tool && visits.get(index - 1) === parent + '/tools' && visits.get(index - 2) === parent)
      return router.history.go(-2)
    void navigate({ to: '/space/$spaceId', params: { spaceId }, resetScroll: false })
  }
  function closeTask() {
    if (!tool) return goStudy()
    const parent = router.buildLocation({ to: '/space/$spaceId/tools', params: { spaceId } }).publicHref
    if (visits.get(router.history.location.state.__TSR_index - 1) === parent) return router.history.back()
    void navigate({ to: '/space/$spaceId/tools', params: { spaceId }, resetScroll: false })
  }
  function openTask(next: StudyTask) {
    if (next === 'study-tools') void navigate({ to: '/space/$spaceId/tools', params: { spaceId }, resetScroll: false })
    else void navigate({ to: '/space/$spaceId/tools/$tool', params: { spaceId, tool: next }, resetScroll: false })
  }
  function openSource(docId: string, page: number, mode: boolean | 'visual' | 'media') {
    const view = typeof mode === 'string' ? mode : mode ? 'quiz' : undefined
    void navigate({ to: '/space/$spaceId/doc/$docId', params: { spaceId, docId }, search: { page, view } })
  }
  useEffect(() => {
    if ((docId && locked) || (tool && !task))
      void navigate({ to: '/space/$spaceId', params: { spaceId }, replace: true })
  }, [docId, locked, tool, task, spaceId, navigate])
  return { task, review, importSources: !!importSources, openTask, closeTask, goStudy,
    openSource, closeSource: () => { if (docId) goStudy() } }
}
