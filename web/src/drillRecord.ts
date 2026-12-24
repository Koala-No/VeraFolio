import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { request } from './api'
import type { Drill } from './packs/domain'
import { server } from './storage'

export async function readDrill(space: string, id: string) {
  const saved = await request<Drill|null>('/' + space + '/drills/' + id)
  const draft = server ? null : await request<Drill|null>('/' + space + '/drill-drafts/' + id)
  return {id, saved, draft:draft?.attempt === (saved?.attempt ?? 0)+1 ? draft : null}
}

export type DrillRecord = Awaited<ReturnType<typeof readDrill>>

export function useDrillRecord(space: string, {id, saved, draft}: DrillRecord, timed = false) {
  const path = '/' + space + '/drills'
  const scope = {id:path + '/' + id}
  const client = useQueryClient()
  const [entry, edit] = useState<Drill>(draft || saved || {id, answer:'', marked:[], seconds:0, attempt:1})
  const [review, show] = useState(!!saved && !draft)
  const [start, begin] = useState<number>()
  const [elapsed, tick] = useState(entry.seconds)
  const saving = useMutation({networkMode:'always', scope, gcTime:0,
    mutationFn:(body:Drill) => request('/' + space + '/drill-drafts/' + id,'PUT',body)})
  const graded = useMutation({networkMode:'always', scope, gcTime:0,
    mutationFn:(body:Drill) => request(path,'PUT',body),
    onSuccess:() => {
      begin(undefined)
      show(true)
      saving.reset()
      client.invalidateQueries({queryKey:['drill-counts',space]})
    }})
  useEffect(() => {
    if (!start) return
    const timer = window.setInterval(() => tick(Math.floor((Date.now()-start)/1000)), 250)
    return () => window.clearInterval(timer)
  },[start])
  function change(fields:Partial<Drill>) {
    const next = {...entry, seconds:elapsed, ...fields}
    edit(next)
    if (!server) saving.mutate(next)
  }
  function restart() {
    change({answer:'', marked:[], attempt:entry.attempt+1, seconds:0})
    show(false)
    tick(0)
    if (timed) begin(Date.now())
  }
  const locked = review || graded.isPending
  const completed = review ? entry.attempt : entry.attempt-1
  return {entry, completed, review, locked, start, begin, elapsed, change, restart, saving, graded}
}
