import { preferenceKey } from './persistence'
import { useSyncExternalStore } from 'react'
import type { Space } from './api'
import type { Translate } from './language'

const key = preferenceKey('sync-state')

export async function returnAfterSync() {
  const selected = /^\/space\/([^/]+)/.exec(location.pathname.slice(import.meta.env.BASE_URL.length - 1))?.[1]
  if (selected) {
    const {localRequest} = await import('./localVault')
    const catalog = await localRequest<Space[]>('','GET')
    if (!catalog.some(space => space.id === selected)) {
      location.replace(import.meta.env.BASE_URL)
      return
    }
  }
  location.reload()
}

export function syncReady() {
  const state = localStorage.getItem(key)
  return state === 'pending' || state === 'synced'
}

export function setSyncState(state: 'pending'|'synced'|'failed'|null) {
  if (state) localStorage.setItem(key,state)
  else localStorage.removeItem(key)
  window.dispatchEvent(new Event(key))
}

export function changed() {
  if (localStorage.getItem(key) === 'synced') setSyncState('pending')
}

function subscribe(notify:()=>void) {
  window.addEventListener(key,notify)
  window.addEventListener('storage',notify)
  return () => {
    window.removeEventListener(key,notify)
    window.removeEventListener('storage',notify)
  }
}

export function useSyncBadge(t:Translate) {
  const state = useSyncExternalStore(subscribe,() => localStorage.getItem(key))
  switch (state) {
    case 'pending': return {label:t('待同步','Pending'), tone:'om-badge om-badge-warn'}
    case 'synced': return {label:t('已同步','Synced'), tone:'om-badge om-badge-ok'}
    case 'failed': return {label:t('同步失败','Sync failed'), tone:'om-badge om-badge-err'}
    default: return {label:t('本地独立','Standalone'), tone:'om-badge om-badge-ok'}
  }
}
