import { useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Undo2 } from 'lucide-react'
import { request, type Space } from './api'
import { useLanguage } from './language'
import { explainMaterialError } from './Materials'
import { removeDrafts, server } from './storage'

const delay = 15
type Target = 'memory' | 'all' | 'history' | 'space'

function UndoWindow({ cancel, execute }: { cancel: () => void; execute: () => void }) {
  const { t } = useLanguage()
  const [seconds, setSeconds] = useState(delay)
  useLayoutEffect(() => {
    const deadline = performance.now() + delay * 1000
    const timer = window.setInterval(() => {
      const left = Math.ceil((deadline - performance.now()) / 1000)
      if (left > 0) setSeconds(left)
      else {
        clearInterval(timer)
        if (document.hidden) cancel()
        else execute()
      }
    }, 1000)
    function leave() {
      clearInterval(timer)
      cancel()
    }
    document.addEventListener('visibilitychange', leave)
    window.addEventListener('pagehide', leave)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', leave)
      window.removeEventListener('pagehide', leave)
    }
  }, [])
  return <div className="om-undo">
    <p role="status">{t('尚未删除。离开此页会取消操作。', 'Nothing deleted yet. Leaving this page cancels the action.')}</p>
    <div className="flex flex-wrap items-center gap-2">
      <button autoFocus className="primary" onClick={cancel}><Undo2 aria-hidden/>{t('撤销', 'Undo')}</button>
      <span role="timer">{t(seconds + ' 秒后执行', 'Runs in ' + seconds + 's')}</span>
      <button className="danger" onClick={event => {
        if (event.detail < 2) execute()
      }}>{t('立即执行', 'Run now')}</button>
    </div>
  </div>
}

export function DataManagement({ space, refreshHistory }: { space: Space; refreshHistory: () => Promise<void> }) {
  const { t } = useLanguage()
  const client = useQueryClient()
  const [target, select] = useState<Target>()
  const [waiting, wait] = useState(false)
  const [undone, setUndone] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const name = space.subject + ' · ' + space.chapter
  const actions = {
    memory: t('清除此空间记忆', 'Clear space memory'),
    all: t('清除全部记忆', 'Clear all memory'),
    history: t('清空学习记录', 'Clear study history'),
    space: t('删除当前空间', 'Delete current space'),
  }
  const remove = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: async (action: Target) => {
      const path = '/' + space.id
      if (action === 'space') {
        await request(path, 'DELETE')
        try {
          await removeDrafts(id => id === space.id)
        } finally {
          window.location.replace(import.meta.env.BASE_URL)
        }
      } else if (action === 'history') {
        await request(path + '/history', 'DELETE', { confirm: true })
        await refreshHistory()
      } else {
        await request(action === 'all' ? '/memory' : path + '/memory', 'DELETE', { confirm: true })
        await client.invalidateQueries({ queryKey: ['memory'] })
      }
    },
    onSuccess: () => select(undefined),
  })
  useLayoutEffect(() => {
    if (!target) trigger.current?.focus()
  }, [target])
  function cancel() {
    setUndone(waiting)
    wait(false)
    select(undefined)
  }
  const memory = target === 'memory' || target === 'all'
  return <div className="om-manage-data">
    <p>{name}</p>
    <h2>{t('危险操作', 'Danger zone')}</h2>
    <div hidden={!!target}>
      {(Object.keys(actions) as Target[]).map(action =>
        server && (action === 'memory' || action === 'all') ? null :
          <div key={action} className="remove">
            <button className="danger" onClick={event => {
              trigger.current = event.currentTarget
              setUndone(false)
              remove.reset()
              select(action)
            }}>{actions[action]}</button>
          </div>)}
      {undone && <p role="status">{t('已撤销，数据未删除。', 'Undone. No data was removed.')}</p>}
      {remove.isSuccess && remove.variables !== 'space' && <p role="status">{remove.variables === 'history'
        ? t('已删除本空间的学习记录。', 'Study history deleted for this space.')
        : remove.variables === 'all' ? t('全部记忆已清除', 'All memory cleared') : t('此空间记忆已清除', 'Space memory cleared')}</p>}
    </div>
    {target && <div className="remove">
      <strong>{actions[target]}</strong>
      {memory ? <>
        <p>{target === 'all' ? t('清除所有空间的记忆与档案？','Clear memory and profiles in all spaces?') :
          t('清除此空间的记忆与档案？','Clear memory and profile in this space?')}</p>
        <p>{t('执行后，本机先清除，其他设备同步后清除。原始作答、已有备份和 WebDAV/S3 历史文件保留。',
          'Clears on this device first and on other devices after sync. Original answers, backups and WebDAV/S3 history remain.')}</p>
      </> : <p>{target === 'history'
        ? t('仅删除「' + name + '」的已交卷记录、已完成练习及相关异议，保留资料和未交卷草稿。执行后无法撤销。',
          'Remove submitted quizzes, completed practice and disputes for “' + name + '”. Sources and unfinished drafts remain. Once executed, this cannot be undone.')
        : t('将删除「' + name + '」及全部资料和学习记录。执行后无法撤销。',
          'Delete “' + name + '” and all its materials and study history. Once executed, this cannot be undone.')}</p>}
      {waiting ? <UndoWindow cancel={cancel} execute={() => {
        wait(false)
        remove.mutate(target)
      }} /> : remove.isPending ? <p role="status">{t('正在执行…', 'In progress…')}</p> : <>
        <p>{t('确认后有 ' + delay + ' 秒可以撤销。', 'You have ' + delay + ' seconds to undo after confirming.')}</p>
        <div className="flex gap-2 flex-wrap">
          <button autoFocus onClick={cancel}>{memory ? t('取消', 'Cancel') : t('取消删除', 'Cancel deletion')}</button>
          <button className="danger" onClick={() => { remove.reset(); wait(true) }}>
            {memory ? t('确认清除', 'Confirm clear') : target === 'history' ? t('永久删除学习记录', 'Permanently delete history') :
              t('永久删除空间', 'Permanently delete space')}
          </button>
        </div>
        {remove.error && <p role="alert">{explainMaterialError(t, remove.error.message,
          t('删除失败，请检查连接后重试。', 'Deletion failed. Check your connection and retry.'))}</p>}
      </>}
    </div>}
  </div>
}
