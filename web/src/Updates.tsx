import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { version } from '../package.json'
import { useLanguage, type Translate } from './language'
import { applyWebUpdate, checkWebUpdate } from './webUpdate'
import './updates.css'

const interval = 6 * 60 * 60 * 1000
const checkedKey = 'verafolio:current:' + version
const skippedKey = 'verafolio:skipped-update'
const platform = import.meta.env.TAURI_ENV_PLATFORM

const failures = {
  network: ['无法连接 GitHub。请检查网络后重试。', 'Cannot reach GitHub. Check your connection and retry.'],
  metadata: ['版本信息不完整，请稍后重新检查。', 'Release information is incomplete. Check again later.'],
  unsupported: ['此设备暂无可用的安装包。', 'No update package is available for this device.'],
  verify: ['更新校验失败，已停止安装。请重试。', 'Verification failed. Please retry.'],
  storage: ['无法保存更新。请检查存储权限和剩余空间。', 'Cannot save the update. Check storage permissions and free space.'],
  install: ['无法启动更新。请检查安装权限后重试。', 'Cannot start the update. Check installation permissions and retry.'],
  busy: ['已有更新在进行，请稍后重试。', 'An update is already running. Try again later.'],
  stale: ['版本已变更，请重新检查更新。', 'The release changed. Check for updates again.'],
} as const

function problem(error: unknown, t: Translate) {
  if (typeof error !== 'string' || !Object.hasOwn(failures, error))
    return t('无法完成更新，请稍后重试。', 'Cannot complete the update. Try again later.')
  const [zh, en] = failures[error as keyof typeof failures]
  return t(zh, en)
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'QuotaExceededError')) throw error
    console.warn('Storage is full. Update preferences will only apply to this session.')
  }
}

function useUpdates() {
  const [online, setOnline] = useState(navigator.onLine)
  const [skipped, setSkipped] = useState(() => localStorage.getItem(skippedKey))
  const [checked] = useState(() => Number(localStorage.getItem(checkedKey)))
  const [progress, setProgress] = useState(0)
  useEffect(() => {
    const connect = () => setOnline(navigator.onLine)
    window.addEventListener('online', connect)
    window.addEventListener('offline', connect)
    return () => {
      window.removeEventListener('online', connect)
      window.removeEventListener('offline', connect)
    }
  }, [])

  const install = useMutation({
    networkMode: 'always',
    mutationFn: async (version: string) => {
      if (!isTauri()) return applyWebUpdate(version)
      setProgress(0)
      const onProgress = new Channel<number>(setProgress)
      await invoke<void>('install_update', { version, onProgress })
      return 'installer' as const
    },
  })
  const check = useQuery({
    queryKey: ['updates', version],
    // About may mount after a background failure where data stayed undefined.
    notifyOnChangeProps: ['data', 'error', 'isFetching'],
    enabled: import.meta.env.PROD && platform !== 'ios' && online && !install.isPending,
    staleTime: interval,
    refetchInterval: interval,
    refetchOnWindowFocus: query => query.state.status !== 'error',
    initialData: checked > 0 && checked <= Date.now() ? null : undefined,
    initialDataUpdatedAt: checked,
    queryFn: async () => {
      const latest = await (isTauri() ? invoke<string | null>('check_update') : checkWebUpdate())
      // Never use a cached version as the source of an installation request.
      if (latest === null) remember(checkedKey, String(Date.now()))
      else localStorage.removeItem(checkedKey)
      return latest
    },
  })
  function dismiss(release: string) {
    setSkipped(release)
    remember(skippedKey, release)
  }
  return { online, skipped, dismiss, check, install, progress }
}

const UpdateContext = createContext<ReturnType<typeof useUpdates> | null>(null)

export function Updates({ children }: { children: ReactNode }) {
  const updates = useUpdates()
  return <UpdateContext value={updates}>
    {children}
    {updates.check.data && updates.check.data !== updates.skipped && <UpdateControls />}
  </UpdateContext>
}

export function UpdateControls({ about = false }: { about?: boolean }) {
  const { t } = useLanguage()
  const { online, check, install, progress, dismiss } = useContext(UpdateContext)!
  const busy = useIsMutating() > 0
  if (platform === 'ios') return <p>{t(
    '请在 App Store 或 TestFlight 中更新知隅。',
    'Update VeraFolio in the App Store or TestFlight.',
  )}</p>
  const latest = check.data
  const active = install.variables === latest
  const done = active && install.data
  const error: unknown = active && install.isError ? install.error : check.error
  const native = isTauri()
  const close = done ? t('关闭更新提示', 'Dismiss update notice') : t('跳过此版本', 'Skip this version')
  function message() {
    if (install.isPending) return native
      ? t(`正在下载 ${progress}%`, `Downloading ${progress}%`)
      : t('正在准备网页更新…', 'Preparing the web update…')
    if (done === 'installer' && platform === 'darwin') return t(
      '请先退出知隅，再将磁盘映像中的 VeraFolio 拖入“应用程序”并确认替换。',
      'Quit VeraFolio, then drag it from the disk image to Applications and confirm replacement.',
    )
    if (done === 'installer') return t('请按系统提示确认安装，应用可能会自动关闭。', 'Confirm installation when prompted. The app may close automatically.')
    if (done === 'download') return t('已开始下载网页版部署包。请解压后更新网站。', 'Web build ZIP download started. Extract it to update your site.')
    if (done === 'reload') return t('正在刷新网页…', 'Reloading…')
    if (!online) return t('当前离线，联网后可更新。', 'You’re offline. Reconnect to update.')
    if (check.isFetching) return t('正在检查更新…', 'Checking for updates…')
    if (error) return problem(error, t)
    if (latest) return native
      ? t('请先保存，应用可能关闭。', 'Save your work first. The app may close.')
      : t('请先保存。网页将刷新或下载网页版部署包。', 'Save your work first. This page will reload or download a web build ZIP.')
    if (latest === null) return t('已是最新版本。', 'You’re up to date.')
  }
  return <section className={about ? 'vf-update-about' : 'vf-update-notice'} aria-label={t('应用更新', 'App updates')}>
    <div aria-live="polite" aria-atomic="true">
      {latest && <strong>{t(`新版本 ${latest}`, `Version ${latest} available`)}</strong>}
      <span className={error ? 'text-(--status-err-fg)' : undefined}>{message()}</span>
    </div>
    {latest && !done && error !== 'stale' && <button type="button" className="primary"
      disabled={!online || busy || check.isFetching} onClick={() => install.mutate(latest)}>
      {native ? t('下载并安装', 'Download and install') : t('更新网页版', 'Update web app')}
    </button>}
    {(about || error === 'stale') && <button type="button" disabled={!online || install.isPending || check.isFetching}
      onClick={() => { install.reset(); void check.refetch() }}>
      {t('检查更新', 'Check for updates')}
    </button>}
    {!about && latest && <button type="button" disabled={install.isPending}
      aria-label={close} title={close} onClick={() => dismiss(latest)}>
      {done ? t('关闭', 'Close') : t('跳过', 'Skip')}
    </button>}
  </section>
}
