import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRootRoute, createRoute, createRouter, RouterProvider, Outlet } from '@tanstack/react-router'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Connection } from './Connection'
import { profileConflict, server, storageUnavailable, webOrigin } from './storage'
import { LanguageProvider, useLanguage } from './language'
import { Updates } from './Updates'
import { Workspace } from './Workspace'
import { observeVisits } from './studyNavigation'
import './quiz.css'
import './StudyTasks.css'
import './Glass.css'

if (['windows', 'macos'].includes(import.meta.env.TAURI_ENV_PLATFORM)) {
  document.documentElement.dataset.nativeGlass = 'true'
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: 'always' } } })
const root = createRootRoute({
  component: App,
  validateSearch: (search): { settings?: string } =>
    typeof search.settings === 'string' ? { settings: search.settings } : {},
})
const library = createRoute({ getParentRoute: () => root, id: 'library', component: Workspace })
const home = createRoute({ getParentRoute: () => library, path: '/' })
const chat = createRoute({ getParentRoute: () => library, path: '/chat/$chatId' })
const spaces = createRoute({ getParentRoute: () => library, path: '/spaces' })
const sources = createRoute({ getParentRoute: () => library, path: '/sources' })
const study = createRoute({
  getParentRoute: () => root, path: '/space/$spaceId', component: Workspace,
  validateSearch: (search): { importSources?: boolean } => search.importSources === true ? { importSources: true } : {},
})
const reading = createRoute({ getParentRoute: () => study, path: '/' })
const documentPage = createRoute({
  getParentRoute: () => study, path: 'doc/$docId',
  validateSearch: ({ page, view }): { page?: number; view?: 'media' | 'visual' | 'quiz' } => ({
    page: typeof page === 'number' && Number.isSafeInteger(page) && page > 0 ? page : undefined,
    view: view === 'media' || view === 'visual' || view === 'quiz' ? view : undefined,
  }),
})
const tools = createRoute({ getParentRoute: () => study, path: 'tools' })
const toolList = createRoute({ getParentRoute: () => tools, path: '/' })
const tool = createRoute({ getParentRoute: () => tools, path: '$tool' })

const router = createRouter({ basepath: import.meta.env.BASE_URL, routeTree: root.addChildren([
  library.addChildren([home, chat, spaces, sources]),
  study.addChildren([reading, documentPage, tools.addChildren([toolList, tool])]),
]) })
observeVisits(router.history)
declare module '@tanstack/react-router' {
  interface Register { router: typeof router }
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
      <Updates><Outlet /></Updates>
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <LanguageProvider><RouterProvider router={router} /></LanguageProvider>
  </QueryClientProvider>,
)

if (import.meta.env.PROD && webOrigin && !server && window.isSecureContext && 'serviceWorker' in navigator) {
  function installOffline() {
    if (navigator.onLine) void navigator.serviceWorker.register(import.meta.env.BASE_URL + 'offline.js', { updateViaCache: 'none' })
      .catch(error => {
        if (!(error instanceof DOMException || error instanceof TypeError)) throw error
        console.warn('Offline installation failed. Retrying when back online.')
      })
  }
  installOffline()
  window.addEventListener('online', installOffline)
}
