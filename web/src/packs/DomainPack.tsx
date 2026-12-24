import { useMutation, useQueryClient } from '@tanstack/react-query'
import { BookOpen, ChevronDown, FilePlus, FolderOpen, ListChecks } from 'lucide-react'
import { request, type Workbench } from '../api'
import { useLanguage } from '../language'
import { packs, playbook, skill, type Domain } from './domain'
import { Bank } from './Bank'
import './domain.css'

export function PackPicker({ value, change }: { value?: string; change?: (id: string) => void }) {
  const { t } = useLanguage()
  return <label className="grid gap-1 min-w-0">{t('学科包', 'Domain pack')}
    <select className="vf-pack-select" name="pack" value={value}
      onChange={event => change?.(event.target.value)}>
      <option value="">{t('通用学习', 'General study')}</option>
      {[...packs].map(([id, pack]) => <option key={id} value={id}>{t(...pack.name)}</option>)}
    </select>
  </label>
}

function useMount(space: Workbench) {
  const client = useQueryClient()
  return useMutation({
    networkMode: 'always',
    scope: { id: 'domain/' + space.id },
    mutationFn: async (value: Domain | File[]) => {
      const domain = space.domain
      let updated: Domain
      if (Array.isArray(value)) {
        const files = value.filter(f => f.name === 'SKILL.md')
        if (!files.length || files.length + domain.skills.length > 8 || files.some(f => f.size > 128000))
          throw new Error('Select up to eight SKILL.md files')
        updated = {...domain, skills: domain.skills.concat(await Promise.all(files.map(f => f.text())))}
      } else updated = value
      playbook(updated, 'explanation')
      return request<Workbench>('/' + space.id + '/domain', 'PUT', updated)
    },
    onSuccess: updated => client.setQueryData(['space', space.id], updated),
  })
}

export function DomainSettings({space}: {space: Workbench}) {
  const { t } = useLanguage()
  const save = useMount(space)
  const domain = space.domain
  const pack = packs.get(domain.pack)
  function add(input: HTMLInputElement) {
    save.mutate(Array.from(input.files!))
    input.value = ''
  }
  return <fieldset disabled={save.isPending || space.quiz_pending} className="grid gap-2 my-3 min-w-0">
    <PackPicker value={domain.pack} change={pack => save.mutate({...domain, pack, preset: ''})} />
    <p>{t('仅读取 SKILL.md。外发前可预览正文。', 'Only SKILL.md is read. Preview the text before sharing.')}</p>
    <div className="flex flex-wrap gap-2">
      <label className="vf-pack-file"><FilePlus aria-hidden />{t('添加 SKILL.md', 'Add SKILL.md')}
        <input className="sr-only" type="file" accept=".md" multiple onChange={e => add(e.currentTarget)} />
      </label>
      <label className="vf-pack-file"><FolderOpen aria-hidden />{t('导入技能目录', 'Import skill folder')}
        <input className="sr-only" type="file" {...{webkitdirectory:''}} onChange={e => add(e.currentTarget)} />
      </label>
    </div>
    {[...(pack ? pack.skills : []), ...domain.skills].map(raw => {
      const { name, body } = skill(raw)
      return <details key={name}>
        <summary>{name}</summary>
        <p className="whitespace-pre-wrap wrap-anywhere">{body}</p>
        {domain.skills.includes(raw) && <button onClick={() => save.mutate({...domain,
          skills: domain.skills.filter(s => s !== raw)})}>{t('移除技能', 'Remove skill')}</button>}
      </details>
    })}
    {save.error && <p role="alert">{t('未保存。请检查学科包和技能文件，确保技能名称不重复后重试。',
      'Changes not saved. Check the pack and skill files for duplicate skill names, then retry.')}</p>}
  </fieldset>
}

export function DomainPack({space, reading, onRead, ref}: {
  ref: React.Ref<HTMLInputElement>
  space: Workbench; reading: boolean; onRead: (reading: boolean) => void
}) {
  const { t } = useLanguage()
  const save = useMount(space)
  const domain = space.domain
  const pack = packs.get(domain.pack)!
  const mastery = (space.result?.summary ?? space.personal_summary)?.mastery
  const topics = new Set(space.cards.flatMap(card => card.topics ?? [card.topic]).concat(Object.keys(mastery ?? {})))
  const coverage = <>
    <div className="vf-coverage">
      {pack.courses.map(course => {
        const seen = course.topics.filter(term => [...topics].some(topic => topic.includes(term)))
        const fill = 15 * seen.length / course.topics.length
        return <details key={course.id} style={{background: `color-mix(in srgb, var(--accent) ${fill}%, var(--bg-surface))`}}>
          <summary>
            <strong>{t(...course.title)}</strong>
            <span>{course.id} · {t('已覆盖', 'Covered')} {seen.length}/{course.topics.length}<ChevronDown aria-hidden /></span>
          </summary>
          <div>{course.topics.map(term => <p key={term}>{term} · {seen.includes(term) ? t('已覆盖', 'Covered') : t('待学', 'Open')}</p>)}</div>
        </details>
      })}
    </div>
    <label className="vf-pack-label">{t('教材约定', 'Convention')}
      <select value={domain.preset}
        disabled={save.isPending} onChange={event => save.mutate({...domain, preset: event.target.value})}>
        <option value="">{t('按原文', 'Use source')}</option>
        {Object.entries(pack.conventions).map(([id,label]) => <option key={id} value={id}>{t(...label)}</option>)}
      </select>
    </label>
    {save.error && <p role="alert">{t('教材约定未保存，请重新选择。', 'Convention not saved. Select it again.')}</p>}
  </>
  return <>
    <div className="vf-pack-switch" role="group" aria-label={t('学习内容', 'Study content')}>
      <button aria-pressed={!reading} onClick={() => onRead(false)}>
        <ListChecks aria-hidden />{t('专项练习', 'Subject drills')}
      </button>
      <button aria-pressed={reading} onClick={() => onRead(true)}>
        <BookOpen aria-hidden />{t('阅读教材', 'Read materials')}
      </button>
    </div>
    <section className="vf-domain" aria-label={t('学科练习', 'Domain practice')} hidden={reading}>
      <Bank key={space.id + domain.pack} space={space} ref={ref} coverage={coverage} />
    </section>
  </>
}
