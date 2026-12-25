import { Combobox } from './Popover'
import { lessonText } from './lessonText'
import { useLanguage, type Language } from './language'
import { useMutation } from '@tanstack/react-query'
import { ChevronDown, ListChecks, Timer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { request, type Action, type SprintOverlay, type SprintRequest, type Workbench } from './api'

const reasons = new Map(Object.entries({
  '手动指定': 'Selected', '重要': 'Important', '回看资料': 'Review materials',
  '答错或不会，先核对关键一步': 'Check the step you missed or left unanswered',
  '待独立验证，换一道新题': 'Try another question on your own',
  '尚未验证': 'Unverified', '已独立通过一次': 'One independent pass',
  '暂时掌握，巩固迁移': 'Try applying this in a new situation',
  '暂停计分，需确认约定或异议': 'Scoring paused until the convention or dispute is resolved',
  '本轮跳过': 'Skipped this round', '待补题': 'Needs questions',
  '单卡暂缓': 'Deferred in single-card mode', '时间不足': 'Not enough time',
}))

export function sprintReason(reason: string, ui: Language) {
  return ui === 'zh-CN' ? reason : reason.split(' · ').map(part => reasons.get(part) ?? part).join(' · ')
}

export function SprintClock({ space }: { space: Workbench }) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [])
  const plan = space.sprint
  if (!plan?.minutes || !space.sprint_started_at) return null
  const elapsed = Math.max(0, Math.floor((now - Date.parse(space.sprint_started_at)) / 60000))
  const left = plan.minutes - elapsed
  const available = left - plan.review_minutes
  const remaining = plan.covered.filter((item) => !space.sprint_done.includes(item.topic))
  const over = remaining.reduce((total, item) => total + item.minutes, 0) > available
  return (
    <div role="timer">
      <strong>{left > 0 ? t('剩余 ', 'Time left · ') + left + t(' 分钟', ' min') : t('时间到，可继续或退出冲刺', 'Time is up. Continue or exit the sprint.')}</strong>
      {left > 0 && over && !space.reading_only && remaining.length > 0 && (
        <p>
          {available > 0
            ? t('建议留 ', 'Save ') + available + t(' 分钟复测、', ' min for retesting and ') + plan.review_minutes + t(' 分钟复盘。', ' min for review. ')
            : t('建议现在复盘。', 'Review now. ')}
          {remaining.length > 1
            ? remaining
                .slice(1)
                .map((item) => lesson(item.topic))
                .join(t('、', ', ')) + t(' 留到下次。', ' can wait until next time.')
            : t('未完成的练习可留到下次。', 'Resume unfinished practice next time.')}
        </p>
      )}
    </div>
  )
}

export function Sprint({
  space,
  study,
  pending,
}: {
  space: Workbench
  study: (action: Action) => void
  pending: boolean
}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const preview = useMutation({
    networkMode: 'always',
    mutationFn: (options: SprintRequest) =>
      request<SprintOverlay>('/' + space.id + '/sprint', 'POST', options),
  })
  const plan = preview.data
  const excluded = Object.entries(space.coverage).flatMap(([name, chapters]) => {
    if (!chapters.length) return [lesson(name)]
    const missing = chapters.filter((c) => !space.available_chapters?.includes(c))
    return missing.length ? [lesson(name) + ' · ' + missing.map(lesson).join(t('、', ', ')) + t('待补资料', ' · Needs materials')] : []
  })
  return (
    <section className="sprint">
      <div className="sprint-actions">
        <button aria-pressed={plan?.minutes === 10} disabled={pending || preview.isPending} onClick={() => preview.mutate({ minutes: 10 })}>
          <Timer aria-hidden />
          {t('还剩 10 分钟', '10 minutes left')}
        </button>
        <button
          aria-pressed={!!plan?.brief}
          disabled={pending || preview.isPending}
          onClick={() => preview.mutate({ minutes: null, brief: true })}
        >
          <ListChecks aria-hidden /> {t('只看关键步骤', 'Key steps only')}
        </button>
      </div>
      {preview.error && <p role="alert">{t('无法预览冲刺计划，请重试。', 'Couldn’t preview the sprint. Try again.')}</p>}
      {plan && (
        <section className="sprint-plan" aria-label={t('冲刺预览', 'Sprint preview')}>
          {!plan.covered.length ? (
            <>
              <h2>{t('只回看一条要点 · 未复测', 'One key point · No retest')}</h2>
              <p>
                {space.cards[space.position] ? lesson(space.cards[space.position].body) :
                  t('先回想「', 'Recall the steps for “') +
                    lesson(plan.deferred[0]?.topic ?? space.chapter) +
                    t('」的解题步骤，待时间充足再独立复测。', '”. Retest independently when you have time.')}
              </p>
            </>
          ) : (
            <header>
              <h2>{plan.brief ? t('只练一张卡', 'One card') : t('预计覆盖', 'Planned coverage')} · {space.subject}</h2>
              {plan.review_minutes > 0 && <span>{t(`留 ${plan.review_minutes} 分钟复盘`, `Save ${plan.review_minutes} min for review`)}</span>}
            </header>
          )}
          {!plan.brief && !plan.minutes && <p>{t('只按优先级排序，不预估每天用时。', 'Sorted by priority without daily time estimates.')}</p>}
          {plan.covered.map(({ topic, minutes, reason }) => (
            <div className="sprint-topic" key={topic}>
              <strong>
                {lesson(topic)} · {minutes} {t('分钟', 'min')}
              </strong>
              <p>{sprintReason(reason, ui)}</p>
            </div>
          ))}
          {(plan.deferred.length > 0 || excluded.length > 0) && (
            <details>
              <summary>{t('本轮未覆盖', 'Outside this round')} <ChevronDown aria-hidden /></summary>
              {plan.deferred.map(({ topic, reason }) => (
                <p key={topic}>{lesson(topic)} · {sprintReason(reason, ui)}</p>
              ))}
              {excluded.length > 0 && <p>{excluded.join(t('、', ', '))}</p>}
            </details>
          )}
          <details>
            <summary>{t('调整顺序和用时', 'Adjust order and time')} <ChevronDown aria-hidden /></summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const fields = new FormData(e.currentTarget)
                const estimates = Object.fromEntries(
                  [...plan.covered, ...plan.deferred].map(({ topic }) => [topic, Number(fields.get(topic))]),
                )
                preview.mutate({
                  ...preview.variables!,
                  minutes: Number(fields.get('minutes')) || null,
                  focus: String(fields.get('focus')) || undefined,
                  important: fields.getAll('important').map(String),
                  estimates,
                })
              }}
            >
              {!plan.brief && (
                <>
                  <label className="flex items-center justify-between">
                    {t('剩余分钟', 'Minutes left')}
                    <input
                      type="number"
                      name="minutes"
                      min={1}
                      max={1440}
                      defaultValue={plan.minutes ?? ''}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => preview.mutate({ ...preview.variables!, minutes: null })}
                  >
                    {t('剩三天', 'Three days left')}
                  </button>
                </>
              )}
              <label>
                {t('指定考点', 'Focus topic')}
                <Combobox name="focus" defaultValue={preview.variables?.focus} options={[
                  {value:'',label:t('按掌握状态','By mastery')},
                  ...[...plan.covered,...plan.deferred].map(({topic})=>({value:topic,label:lesson(topic)})),
                ]} />
              </label>
              <p>{t('勾选重要考点，修改预计分钟数。', 'Mark important topics and adjust estimated minutes.')}</p>
              {[...plan.covered, ...plan.deferred].map(({ topic, minutes }) => (
                <div key={topic} className="flex items-center justify-between gap-1">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      name="important"
                      value={topic}
                      defaultChecked={preview.variables?.important?.includes(topic)}
                    />
                    {lesson(topic)}
                  </label>
                  <input
                    type="number"
                    name={topic}
                    required
                    min={1}
                    max={1440}
                    defaultValue={minutes}
                    aria-label={lesson(topic) + t('用时', ' · Minutes')}
                  />
                </div>
              ))}
              <button>{t('更新预览', 'Update preview')}</button>
            </form>
          </details>
          <footer>
            <p>{t('原范围和未交卷草稿都会保留。', 'Your scope and unfinished draft will stay intact.')}</p>
            <button disabled={pending} onClick={() => preview.reset()}>
              {t('取消预览', 'Cancel preview')}
            </button>
            <button
              className="primary"
              disabled={pending || !plan.covered.length}
              onClick={() => study({ start_sprint: preview.variables!, confirmed_plan: plan })}
            >
              {t('开始冲刺', 'Start sprint')}
            </button>
          </footer>
        </section>
      )}
    </section>
  )
}
