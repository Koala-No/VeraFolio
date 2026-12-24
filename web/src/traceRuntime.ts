import { useSyncExternalStore } from 'react'
import { server } from './storage'

export type TraceRuntime = 'local-python' | 'local-c' | 'micropython' | 'python' | 'c' | 'cpp'

function runtimeKey() {
  return server ? 'verafolio.trace.runtime:' + server : 'verafolio.trace.runtime'
}

function parse(value: string): TraceRuntime {
  if (value === 'local-python' || value === 'local-c' || value === 'micropython') return value
  if (server && (value === 'python' || value === 'c' || value === 'cpp')) return value
  throw new Error('Unavailable trace runtime: ' + value)
}

export function setTraceRuntime(value: string) {
  const key = runtimeKey()
  localStorage.setItem(key, parse(value))
  window.dispatchEvent(new Event(key))
}

function subscribe(notify: () => void) {
  const key = runtimeKey()
  window.addEventListener(key, notify)
  return () => window.removeEventListener(key, notify)
}

export function useTraceRuntime() {
  return useSyncExternalStore(subscribe, () => parse(localStorage.getItem(runtimeKey()) ?? 'local-python'))
}
