import { curriculum } from './curriculum.ts'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useParams, useMatches } from '@tanstack/react-router'
import { useEffect } from 'react'
import { AccessDenied, request, type Space, type Workbench } from './api'
import { Home } from './Home'
import { Connection } from './Connection'
import { vaultRecovery } from './persistence'
import { localDraft, localReview, removeDrafts, server } from './storage'
import { useSourceUpdates } from './LinkedSources'
import { useLanguage } from './language'
import { Chapter, useIsDesktop } from './StudyShell'
import { SpaceCreateForm } from './SpaceForms'

export function Workspace() {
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
  const navigate = useNavigate()
  const desktop = useIsDesktop()
  const { spaceId: selected, chatId } = useParams({ strict: false })
  const path = useMatches({ select: matches => matches.at(-1)?.fullPath })
  const shelf = path === '/sources' ? 'sources' : path === '/spaces' ? 'learn' : 'home'
  const fallbackId = selected ?? catalog.data?.[0]?.id ?? curriculum?.id
  const home = !selected && (shelf !== 'home' || chatId || !curriculum || catalog.data?.length === 0)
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
      page={shelf} chatId={chatId}
      visitShelf={page => void navigate({ to: page === 'sources' ? '/sources' : page === 'learn' ? '/spaces' : '/' })}
      open={(spaceId, source, action) => {
        if (source) {
          const [docId, , page] = source.split('/')
          void navigate({ to: '/space/$spaceId/doc/$docId', params: { spaceId, docId }, search: { page: Number(page) } })
        } else if (action === 'review') {
          void navigate({ to: '/space/$spaceId/tools/$tool', params: { spaceId, tool: 'study-plan' } })
        } else void navigate({ to: '/space/$spaceId', params: { spaceId }, search: action === 'import' ? { importSources: true } : {} })
      }} />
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
        {(!localFailure || selected) && <a className="inline-flex items-center underline" href={import.meta.env.BASE_URL}>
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
