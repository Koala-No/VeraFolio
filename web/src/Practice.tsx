import { answerExplanation, lessonText } from './lessonText'
import { QuestionText } from './AnswerMarkdown'
import { Brief } from './LearnerMemory'
import { Scratchpad } from './Ink'
import { useLanguage, type Translate } from './language'
import { useIsMutating, type UseMutateFunction } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { AttemptGrade } from './AttemptGrade'
import { PracticeNumber, QuestionChoices } from './Quiz'
import { choiceKeys, type Action, type Attempt, type Workbench, type PracticeCard, type VariantOrigin } from './api'
import { Reading } from './Reading'
import { Privacy, saveMessage, type SaveStatus, SyncStatus } from './Privacy'
import { practiceSelection, server } from './storage'
import { Tutor, WidgetText } from './Tutor'

export function variantLabel(t: Translate, origin: VariantOrigin, status: Attempt['verification_status']) {
  if (origin.provenance === 'curated') {
    if (status === 'unverified') return t('未核验 · 仅供练习', 'Unverified · Practice only')
    return status === 'rule_verified' ? t('学科包应用题 · 规则已核验', 'Subject pack · Rule verified') : t('自编变式 · 已核验', 'Curated variant · Verified')
  }
  if (origin.provenance === 'imported') return t('个人题库 · 已确认', 'My question bank · Confirmed')
  const source = t('AI 生成变式', 'AI variant')
  return source + (status === 'rule_verified' ? t(' · 规则已核验', ' · Rule verified') : t(' · 待核验 · 仅供练习', ' · Unverified · Practice only'))
}

export function promptUnderTopic(prompt: string, { topic, verification_status }: Pick<Attempt, 'topic' | 'verification_status'>) {
  const prefix = topic + ' · '
  return !server && (verification_status === 'rule_verified' || verification_status === 'unverified') && prompt.startsWith(prefix)
    ? prompt.slice(prefix.length)
    : prompt
}

type PracticeProps = {
  space: Workbench
  study: UseMutateFunction<Workbench, Error, Action, boolean | undefined>
  pending: boolean
}

export function MissingVariant({ topic, space, pending, study, firstPass }: PracticeProps & { topic: string; firstPass: boolean }) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const round = space.result?.attempts[0].batch_token
  return (
    <>
      <p className="vf-result-note">{firstPass
        ? t('还需独立答对另一道已核验的新题，目前题库中暂无。', 'You need one more independent pass for this topic. No new verified question is available yet.')
        : t('待补题 · 暂无已核验的新变式题。', 'No new verified variants available.')}</p>
      {round && space.candidate_topics?.includes(topic) && (
        <button disabled={pending} onClick={() => study({ practice: topic, round_token: round })}>
          {t('AI 变式 ·', 'AI variant ·')} {lesson(topic)}
        </button>
      )}
      {round && server && space.tutor_available && !space.quiz_pending && <Tutor space={space} topic={topic} />}
    </>
  )
}

export function Practice({ card, space, study, pending: updating }: PracticeProps & { card: PracticeCard }) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const { batch_token: practice_token, topic, hints, attempt, feedback } = card
  const [selection, setSelection] = useState<{ sheet: string; local?: boolean }>()
  // A local pick renders before the parent receives the mutation notification.
  const saving = useIsMutating({ mutationKey: ['study', space.id] })
  const pending = updating || saving > 0
  const sheet = selection?.sheet ?? card.sheet
  const unsaved = !pending && (sheet !== card.sheet || selection?.local === false)
  const status: SaveStatus = pending ? 'saving' : unsaved
    ? { local: !!selection?.local }
    : sheet ? 'saved' : 'select'
  useEffect(() => {
    if (attempt) return
    practiceSelection(space.id, practice_token)
      .then((local) => {
        if (local) setSelection((current) => current ?? local)
      })
      .catch(() => {})
  }, [space.id, practice_token, attempt])
  const article = useRef<HTMLElement>(null)
  useEffect(() => {
    article.current?.focus({ preventScroll: true })
    article.current?.scrollIntoView({ block: 'start' })
  }, [attempt?.batch_token])
  if (useContext(Privacy)?.staleSources) return null
  function pick(selection: string) {
    setSelection({ sheet: selection })
    study({ practice_token, selection }, {
      onError: (_, __, stored) => setSelection({ sheet: selection, local: !!stored && !!server }),
    })
  }
  const { result } = space
  const summary = result?.summary ?? space.personal_summary
  const state = summary?.mastery[topic]
  const prompt = lesson(promptUnderTopic(card.prompt, card))
  const readingMaterials = space.material_space && (space.reading_only || space.cards.length > 0)
  const mastered = state === 'provisionally_mastered'
  const reference = card.verification_status === 'unverified'
  const available = space.recommendations.map((item) => item.topic)
  const remaining = space.sprint?.covered.filter((item) => !space.sprint_done.includes(item.topic))
  const next = remaining
    ? remaining.find((item) => item.topic !== topic)?.topic
    : available.find(
        (candidate) => candidate !== topic && (!result || result.summary.queue.includes(candidate)),
      )
  const skipped = attempt?.confidence === 'self_skipped'
  const passed = !!feedback?.correct && (summary
    ? summary.evidence[topic]?.some(row => row.batch_token === practice_token && row.question_id === card.id) === true
    : attempt?.confidence === 'confident' && !attempt.hints_used && !attempt.solution_viewed)
  const uncertain = sheet.length === 2 && sheet.endsWith('?')
  return (
    <section className="om-card practice" aria-label={t('变式练习', 'Variant practice')} ref={article} tabIndex={-1}>
      {!server && <Brief space={space} pending={pending} hint={()=>study({practice_token,hint:1})}/>}
      <header className="quiz-header">
        <div>
          <h1>{lesson(topic)}</h1>
          <span>{variantLabel(t, card, card.verification_status)}</span> · <PracticeNumber previous={card.previous_attempts}/>
        </div>
      </header>
      {attempt && feedback ? (
        <>
          <div className="practice-prompt"><QuestionText text={prompt}/></div>
          <AttemptGrade
            attempt={attempt}
            grade={feedback}
            options={card.options.map(lesson)}
            paused={t('待核对约定', 'Check convention')}
            pending={pending}
            study={study}
          />
          {!reference && !feedback.disputed && !skipped && (
            <p role="status" className="practice-progress">
              {passed && <strong>{t('复测通过', 'Retest passed')}</strong>}
              {feedback.correct && attempt.hints_used > 0 && <strong>{t('借助提示完成', 'Solved with hints')}</strong>}
              {passed && mastered && t('暂时掌握', 'Provisional mastery')}
              {passed && state === 'verified_once' && t('新题独立通过 1 次', 'One new question passed independently')}
              {state === 'needs_verification' && t('待独立验证', 'Needs independent retest')}
              {state === 'needs_remediation' && t('待补', 'Needs review')}
            </p>
          )}
          {!feedback.disputed && <WidgetText text={lesson(answerExplanation(t, attempt, feedback))} space={space} />}
          {feedback.citation && <Reading citation={feedback.citation} />}
          {!space.sprint &&
            !readingMaterials &&
            !feedback.disputed &&
            !mastered &&
            !skipped &&
            !result?.summary.skipped.includes(topic) &&
            (!available.includes(topic) ? (
              <MissingVariant topic={topic} space={space} pending={pending} study={study} firstPass={passed && state === 'verified_once'} />
            ) : (
              <button
                className="primary"
                disabled={pending}
                onClick={() => study({ practice: topic, round_token: card.round_token })}
              >
                {t('练习新题', 'Try a new question')}
              </button>
            ))}
        </>
      ) : (
        <>
          <fieldset className="question" disabled={pending}>
            <legend><QuestionText text={prompt}/></legend>
            <QuestionChoices question={card} lesson={lesson} selected={sheet[0]} pick={pick} />
            <div className="answer-flags">
              <button
                disabled={!sheet || !choiceKeys(card.options).includes(sheet[0])}
                aria-pressed={uncertain}
                onClick={() => pick(uncertain ? sheet[0] : sheet + '?')}
              >
                {t('不确定', 'Unsure')}
              </button>
              <button aria-pressed={sheet === '?'} onClick={() => pick('?')}>
                {t('不会', 'I don’t know')}
              </button>
              <button aria-pressed={sheet === '跳'} onClick={() => pick('跳')}>
                {t('自评跳过', 'Skip (I know)')}
              </button>
            </div>
          </fieldset>
          <div className="practice-submit">
            <p role="status" className={unsaved ? 'unsaved' : ''}>
              {sheet && (sheet === '?' ? t('不会', 'I don’t know') : sheet === '跳' ? t('跳过', 'Skipped') : t('已选 ', 'Selected ') + sheet) + ' · '}
              {saveMessage(t, status)}
            </p>
            <button
              className="primary"
              disabled={pending || !sheet}
              onClick={() => study({ practice_token, response: sheet })}
            >
              {t('提交本题', 'Submit answer')}
            </button>
          </div>
          {sheet && <SyncStatus label={t('练习', 'Practice')} status={status} />}
          {unsaved && <button id="sync-action" onClick={() => pick(sheet)}>{t('重试保存', 'Retry save')}</button>}
          <div className="flex flex-wrap gap-2">
            {[1, 2].map((step) => (
              <button
                key={step}
                disabled={pending || hints.length !== step - 1}
                onClick={() => study({ practice_token, hint: step })}
              >
                {t('提示', 'Hint')} {step}
              </button>
            ))}
            <button disabled={pending} onClick={() => study({ practice_token, reveal: true })}>
              {t('查看答案', 'Show answer')}
            </button>
          </div>
          <p className="text-sm text-[var(--ink-muted)]">
            {reference
              ? t('本题不计分，不影响考点掌握状态。查看答案后本题结束。', 'This question is ungraded and does not affect mastery. Revealing the answer ends the attempt.')
              : t('查看答案即结束。用提示或选「不确定」不算独立通过。', 'Showing the answer ends this attempt. Using hints or choosing Unsure rules out an independent pass.')}
          </p>
          {hints.map((hint, i) => (
            <p key={hint} className="detail">
              {t(`第 ${i + 1} 步`, `Step ${i + 1}`)} · {lesson(hint)}
            </p>
          ))}
        </>
      )}
      <div id="practice-scratchpad" tabIndex={-1}>
        <Scratchpad question={card} aid={attempt || hints.length ? undefined : {
          pending,
          confirm: send => study({ practice_token, hint: 1 }, { onSuccess: send }),
        }} />
      </div>
      {next && (
        <button disabled={pending} onClick={() => study({ practice: next, round_token: card.round_token })}>
          {remaining?.[0]?.topic === next ? t('继续', 'Continue') : t('切换考点', 'Switch topic')}
        </button>
      )}
      {(result || readingMaterials) && !space.sprint && (
        <button disabled={pending} onClick={() => study({ pause_practice: practice_token })}>
          {readingMaterials ? t('返回资料', 'Back to sources') : t('返回逐题回顾', 'Back to review')}
        </button>
      )}
    </section>
  )
}
