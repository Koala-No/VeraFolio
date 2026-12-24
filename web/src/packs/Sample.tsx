import { useMutation, useQueryClient } from '@tanstack/react-query'
import { BookOpen } from 'lucide-react'
import { request, type Workbench } from '../api'
import { useLanguage } from '../language'
import { server } from '../storage'
import { samples } from './exercises'

export function Sample({ open }: { open: (id: string) => void }) {
  const { t } = useLanguage()
  const client = useQueryClient()
  const chapter = useMutation({
    networkMode: 'always',
    mutationFn: (sample: string) => request<Workbench>('', 'POST', { sample }),
    onSuccess: async space => {
      client.setQueryData(['space', space.id], space)
      await client.invalidateQueries({ queryKey: ['spaces'] })
    },
  })
  if (server) return null
  return <div className="mt-3 self-center">
    {[...samples].map(([name, sample]) =>
      <button key={name} disabled={chapter.isPending} aria-label={t(...sample.label)}
        onClick={() => chapter.mutate(name, { onSuccess: space => open(space.id) })}>
        <BookOpen aria-hidden/>{t(...sample.label)}
        <small>{t('离线 · 90 秒', 'Offline · 90 sec')}</small>
      </button>)}
    {chapter.error && <p role="alert">{chapter.error.message}</p>}
  </div>
}
