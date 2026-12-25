import { version } from '../package.json'

const repo = 'github.com/Koala-No/VeraFolio'
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

function newer(a: string, b: string) {
  const [major, minor, patch] = a.split('.').map(Number)
  const [current, feature, fix] = b.split('.').map(Number)
  return (major - current || minor - feature || patch - fix) > 0
}

function filename(release: string) {
  return 'VeraFolio_' + release + '_web.zip'
}

export async function checkWebUpdate(): Promise<string | null> {
  const response = await fetch('https://api.github.com/repos/Koala-No/VeraFolio/releases?per_page=30', {
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000),
  }).catch(() => { throw 'network' })
  if (!response.ok) throw 'network'
  const releases = await response.json().catch(() => { throw 'metadata' })
  if (!Array.isArray(releases)) throw 'metadata'
  let latest = version
  for (const release of releases) {
    if (release?.draft !== false || release.prerelease !== false
      || typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) continue
    const tag = release.tag_name.slice(1)
    if (!stable.test(tag) || !newer(tag, latest)) continue
    if (Array.isArray(release.assets) && release.assets.some((asset: { name: string, state: string }) =>
      asset?.name === filename(tag) && asset.state === 'uploaded')) latest = tag
  }
  return latest === version ? null : latest
}

async function activateBuild(registration: ServiceWorkerRegistration, release: string) {
  await registration.update()
  const worker = registration.waiting ?? registration.installing
  if (!worker) return
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish('install'), 90000)
    const finish = (failure?: string) => {
      clearTimeout(timer)
      worker.removeEventListener('statechange', changed)
      if (failure) reject(failure)
      else resolve()
    }
    const changed = () => {
      if (worker.state === 'installed') worker.postMessage({ activateVersion: release })
      if (worker.state === 'activated') finish()
      if (worker.state === 'redundant') finish('verify')
    }
    worker.addEventListener('statechange', changed)
    changed()
  })
}

export async function applyWebUpdate(release: string): Promise<'download' | 'reload'> {
  if (!stable.test(release) || !newer(release, version)) throw 'stale'
  // A deployment on this origin can replace the offline cache. GitHub cannot replace a site's files.
  const response = await fetch(import.meta.env.BASE_URL + 'version.json', {
    cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (response?.ok && response.headers.get('content-type')?.includes('application/json')) {
    const build = await response.json().catch(() => { throw 'metadata' })
    if (typeof build?.version !== 'string' || !stable.test(build.version)) throw 'metadata'
    if (!newer(release, build.version)) {
      const registration = await navigator.serviceWorker?.getRegistration()
      if (registration?.active?.scriptURL === location.origin + import.meta.env.BASE_URL + 'offline.js') {
        await activateBuild(registration, build.version)
      }
      location.reload()
      return 'reload'
    }
  }
  const link = document.createElement('a')
  link.href = 'https://' + repo + '/releases/download/v' + release + '/' + filename(release)
  link.download = filename(release)
  link.referrerPolicy = 'no-referrer'
  link.click()
  return 'download'
}
