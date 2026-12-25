import { fieldRadius } from './fieldRadius'
import { lessonText } from './lessonText'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { request, type Action, type Workbench } from './api'
import { diagnostic } from './filePrivacy'
import { PackPicker } from './packs/DomainPack'
import { packs } from './packs/domain'
import { useLanguage } from './language'

export function ScopeEditor({
  space,
  pending,
  study,
}: {
  space: Workbench
  pending: boolean
  study: (action: Action) => void
}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const [units, setUnits] = useState(() =>
    Object.entries(space.coverage).map(([name, chapters]) => ({ name, chapters: chapters.join('\n') })),
  )
  const [error, setError] = useState('')
  return (
    <details className="om-scope-editor">
      <summary>{t('调整学习范围', 'Edit scope')}</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const coverage = Object.fromEntries(
            units.map(({ name, chapters }) => [
              name.trim(),
              chapters
                .split('\n')
                .map((chapter) => chapter.trim())
                .filter(Boolean),
            ]),
          )
          if (Object.keys(coverage).length !== units.length) {
            setError(t('请为各单元填写不同的名称。', 'Give each unit a different name.'))
            return
          }
          setError('')
          study({ coverage })
        }}
      >
        <p className="om-muted-note">{t(`每行一章，需保留当前章节「${space.chapter}」。章节留空表示暂未覆盖。`, `Enter one chapter per line. Keep “${lesson(space.chapter)}” in scope. Leave a unit blank to exclude it.`)}</p>
        {units.map((unit, i) => (
          <fieldset key={i}>
            <label>
              {t('单元名称', 'Unit name')} {i + 1}
              <input
                required
                maxLength={80}
                pattern=".*\S.*"
                value={unit.name}
                onChange={(e) =>
                  setUnits(units.map((u, j) => (j === i ? { ...unit, name: e.target.value } : u)))
                }
              />
            </label>
            <label>
              {t('所含章节', 'Chapters')} {i + 1}
              <textarea ref={fieldRadius}
                rows={2}
                value={unit.chapters}
                onChange={(e) =>
                  setUnits(units.map((u, j) => (j === i ? { ...unit, chapters: e.target.value } : u)))
                }
              />
            </label>
            {units.length > 1 && (
              <button type="button" onClick={() => setUnits(units.filter((_, j) => i !== j))}>
                {t('移除单元', 'Remove unit')} {i + 1}
              </button>
            )}
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setUnits([...units, { name: '', chapters: '' }])}>
            {t('添加单元', 'Add unit')}
          </button>
          <button className="primary" disabled={pending}>
            {t('保存学习范围', 'Save scope')}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  )
}

export const createSpaceKey = ['create-space']

export function SpaceCreateForm({ onCancel, initialPack = '', importSources = false }: {
  onCancel?: () => void; initialPack?: string; importSources?: boolean
}) {
  const { t } = useLanguage()
  const client = useQueryClient()
  const navigate = useNavigate()
  const [pack, setPack] = useState(initialPack)
  const [subject, setSubject] = useState<string>()
  const [chapter, setChapter] = useState<string>()
  const selected = packs.get(pack)
  const first = selected?.courses[0]
  const defaultChapter = first ? t(...first.title) : t('第一章', 'Chapter 1')
  const create = useMutation({
    mutationKey: createSpaceKey,
    networkMode: 'always',
    mutationFn: (scope: FormData) => {
      const { pack, ...fields } = Object.fromEntries(scope)
      return request<Workbench>('', 'POST', { ...fields, domain: { pack, preset: '', skills: [] } })
    },
    onSuccess: async (space) => {
      client.setQueryData(['space', space.id], space)
      await client.invalidateQueries({ queryKey: ['spaces'] })
    },
  })
  return (
    <form
      className="om-new-space-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (client.isMutating({ mutationKey: createSpaceKey })) return
        const data = new FormData(e.currentTarget)
        if (data.get('chapter') === '') data.set('chapter', defaultChapter)
        create.mutate(data, {
          // A late reply must not redirect someone who has left this space.
          onSuccess: (space) => void navigate({ to: '/space/$spaceId', params: { spaceId: space.id }, search: importSources ? { importSources } : {} }),
        })
      }}
    >
      <label>
        {t('学科名称', 'Subject')}
        <input name="subject" required maxLength={32} pattern=".*\S.*" value={subject ?? (selected ? t(...selected.name) : '')}
          onChange={e => setSubject(e.target.value)} />
      </label>
      <label>
        {t('当前章节', 'Current chapter')}
        <input name="chapter" maxLength={80} pattern=".*\S.*" value={chapter ?? defaultChapter} placeholder={defaultChapter}
          onChange={e => setChapter(e.target.value)} />
      </label>
      <PackPicker value={pack} change={setPack}/>
      {first && <div role="group" aria-label={t('推荐章节', 'Suggested chapters')} className="flex flex-wrap gap-1">
        {selected!.courses.map(course => <button key={course.id} type="button" onClick={() => setChapter(t(...course.title))}>
          {t(...course.title)}
        </button>)}
      </div>}
      {importSources && <p>{t('创建后将打开资料导入窗口。', 'The import dialog opens after creation.')}</p>}
      <div className="flex flex-wrap gap-2">
        {onCancel && (
          <button type="button" disabled={create.isPending} onClick={onCancel}>
            {t('取消新建', 'Cancel creation')}
          </button>
        )}
        <button className="primary" disabled={create.isPending}>
          {t('创建并进入', 'Create and open')}
        </button>
      </div>
      {create.error && (
        <p role="alert" className="w-full">
          {diagnostic(create.error.message)}
        </p>
      )}
    </form>
  )
}
