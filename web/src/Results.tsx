import { ArrowLeft, ArrowRight, ChartNoAxesColumn, ChevronDown, ListChecks, RotateCcw } from 'lucide-react'
import './Results.css'
import { answerExplanation, lessonText } from './lessonText'
import { QuestionText } from './AnswerMarkdown'
import { PracticeNumber } from './Quiz'
import { Scratchpad } from './Ink'
import { useLanguage, type Translate } from './language'
import type React from 'react'
import { Fragment, useEffect, useRef } from 'react'
import type { Action, BatchResult, Workbench } from './api'
import { AnswerComparison, AttemptGrade } from './AttemptGrade'
import { widgetBlocks } from './markdown'
import { Conventions } from './Conventions'
import { localDraft } from './storage'
import { curriculum } from './curriculum.ts'
import { Reading } from './Reading'
import { MissingVariant, Practice, promptUnderTopic, variantLabel } from './Practice'
import { samples } from './packs/exercises'
import { Tutor, WidgetText } from './Tutor'

export function masteryLabel(t: Translate, state: string) {
  const labels: Record<string, string> = {
    unverified: t('未验证', 'Unverified'),
    needs_remediation: t('待补', 'Needs review'),
    needs_verification: t('待独立验证', 'Needs independent retest'),
    verified_once: t('独立正确 1 次', 'One independent pass'),
    provisionally_mastered: t('暂时掌握', 'Provisional mastery'),
    conflict_suspended: t('暂停计分', 'Scoring paused'),
  }
  return labels[state] ?? state
}

export function masteryBadgeClass(state: string) {
  if (state === 'provisionally_mastered') return 'om-badge om-badge-ok'
  if (state === 'needs_remediation' || state === 'conflict_suspended') return 'om-badge om-badge-err'
  if (state === 'needs_verification') return 'om-badge om-badge-warn'
  if (state === 'verified_once') return 'om-badge om-badge-accent'
  return 'om-badge'
}

function pauseReason(t: Translate, result: BatchResult) {
  return result.conflict?.active ? t('原题选项与当前约定不匹配', 'Original choices conflict with the active convention') : t('待确认教材约定', 'Confirm the textbook convention')
}

function tally(entries: [string, number][]) {
  return entries.filter(([, count]) => count > 0).map(([label, count]) => label + ' ' + count).join(' · ')
}

function ReviewPreview({ space, result, index }: { space: Workbench; result: BatchResult; index: number }) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const attempt = result.attempts[index]
  const grade = result.feedback[index]
  const question = space.questions.find(q => q.id === attempt.question_id)!
  return (
    <div className="vf-priority-preview">
      <p>{lesson(result.summary.queue.length ? promptUnderTopic(question.prompt, attempt) : question.prompt)}</p>
      <AnswerComparison
        attempt={attempt}
        grade={grade}
        options={question.options.map(lesson)}
        paused={pauseReason(t, result)}
      />
      {grade && !grade.disputed && <p>{widgetBlocks(lesson(answerExplanation(t, attempt, grade)))[0].text}</p>}
    </div>
  )
}

export function ResultsLedger({
  space,
  result,
  pending,
  study,
  showPreview,
  autoFocusSummary = false,
  onSummaryFocused,
  onJumpToCenter,
}: {
  space: Workbench
  result: BatchResult
  pending: boolean
  study: (action: Action) => void
  showPreview: boolean
  autoFocusSummary?: boolean
  onSummaryFocused?: () => void
  onJumpToCenter?: (targetId?: string, event?: React.MouseEvent) => void
}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const { attempts, summary, feedback } = result
  const card = space.practice
  const summaryRef = useRef<HTMLElement>(null)
  const { counts, queue, mastery, retest } = summary
  const { right = 0, wrong = 0, unknown = 0, self_skipped = 0, unanswered = 0, unverified = 0 } = counts
  const outcomes = tally([
    [t('答对', 'Correct'), right], [t('答错', 'Incorrect'), wrong], [t('不会', 'I don’t know'), unknown],
    [t('跳过', 'Skipped'), self_skipped], [t('未答', 'Unanswered'), unanswered],
    [t('仅供练习', 'Practice only'), unverified],
  ])
  const suspended = feedback.filter((item) => !item).length
  const disputed = feedback.filter((item) => item?.disputed).length
  useEffect(() => {
    if (!autoFocusSummary || card) return
    summaryRef.current?.focus({ preventScroll: true })
    summaryRef.current?.scrollIntoView({ block: 'start' })
    onSummaryFocused?.()
  }, [autoFocusSummary, card, onSummaryFocused])

  return (
    <section
      className="om-panel-card om-ledger-summary"
      aria-label={t('交卷摘要', 'Submission summary')}
      tabIndex={-1}
      ref={summaryRef}
    >
      <header aria-live="polite">
        <h2>{t('交卷摘要', 'Submission summary')}</h2>
        {outcomes && <p>{outcomes}</p>}
        {suspended > 0 && (
          <p className="vf-result-warning">
            {pauseReason(t, result)} · {t(`暂停计分 ${suspended} 题`, `Scoring paused · ${suspended}`)}
          </p>
        )}
        {disputed > 0 && <p className="vf-result-warning">{t(`异议待处理 ${disputed} 题`, `Disputes pending · ${disputed}`)}</p>}
      </header>
      <nav className="vf-review-queue" aria-label={t('补弱队列', 'Review queue')}>
        {!queue.length && (
          <>
            <p>{t('本轮暂无待补项', 'Nothing to review this round')}</p>
            {!card && (
              <>
                <a href={'#' + attempts[0].question_id} onClick={e => onJumpToCenter?.(attempts[0].question_id, e)}>
                  {t('逐题回顾', 'Review answers')} <ArrowRight aria-hidden />
                </a>
                {showPreview && <ReviewPreview space={space} result={result} index={0} />}
              </>
            )}
          </>
        )}
        {queue.map((topic, priority) => {
          const index = attempts.findIndex((a) => a.topic === topic)
          const missing = result.missing_topics.includes(topic)
          const state = masteryLabel(t, mastery[topic])
          if (card)
            return (
              <button
                key={topic}
                disabled={pending || missing}
                onClick={() => {
                  study({ practice: topic, round_token: card.round_token })
                  onJumpToCenter?.()
                }}
              >
                {lesson(topic)} · {missing ? t('待补题', 'Needs questions') : state}
              </button>
            )
          return (
            <Fragment key={topic}>
              <a
                href={'#' + attempts[index].question_id}
                onClick={(event) => onJumpToCenter?.(attempts[index].question_id, event)}
              >
                <span>
                  {priority === 0 && t('先回顾', 'Review ')}
                  {t(`第 ${index + 1} 题`, `Question ${index + 1}`)} · {lesson(topic)}
                </span>
                <span>{state}</span>
                <ArrowRight aria-hidden />
              </a>
              {showPreview && priority === 0 && <ReviewPreview space={space} result={result} index={index} />}
            </Fragment>
          )
        })}
      </nav>
      <div className="vf-result-details">
        {Object.keys(mastery).length > 0 && (
          <details>
            <summary><ListChecks aria-hidden />{t('考点掌握状态', 'Topic mastery')}<ChevronDown aria-hidden /></summary>
            <table className="om-mastery-table" aria-label={t('考点掌握状态', 'Topic mastery')}>
              <thead>
                <tr>
                  <th scope="col">{t('考点', 'Topic')}</th>
                  <th scope="col">{t('状态', 'Status')}</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(mastery).map(([topic, state]) => (
                  <tr key={topic}>
                    <td>{lesson(topic)}</td>
                    <td>{masteryLabel(t, state)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
        <details>
          <summary><ChartNoAxesColumn aria-hidden />{t('作答与复测统计', 'Quiz and retest details')}<ChevronDown aria-hidden /></summary>
          <p>{t(`共 ${attempts.length} 题，有效选项 ${right + wrong} 题`, `${right + wrong} of ${attempts.length} questions answered`)}</p>
          <p>{t('答对', 'Correct')} {right} · {t('答错', 'Incorrect')} {wrong}</p>
          <h3>{t('补弱后新题独立通过率', 'Independent retest pass rate after review')}</h3>
          {retest.total ? (
            <>
              <strong>{t('独立通过', 'Passed independently')} {retest.passed}/{retest.total}</strong>
              <p>{t('已提供首道新题', 'First new question available')} {retest.total - retest.missing}/{retest.total}</p>
              <p>{t('可提供两道独立新题的考点', 'Topics with two independent variants')} {retest.paired}/{retest.total}</p>
              <p>{tally([
                [t('未开始', 'Not started'), retest.not_started], [t('辅助完成', 'Assisted'), retest.assisted],
                [t('缺题', 'Unavailable'), retest.missing], [t('放弃', 'Abandoned'), retest.abandoned],
                [t('未通过', 'Failed'), retest.failed],
              ])}</p>
              <p className="vf-result-note">{t(
                '按本轮需要补弱的考点计算。首道已核验的新题须不看提示或解析，首次作答有把握且答对，才算独立通过。',
                'For each topic needing review, only the first new verified question counts. Answer it correctly and confidently on the first try without hints or the solution.',
              )}</p>
            </>
          ) : (
            <p>{t('不适用', 'N/A')}</p>
          )}
        </details>
      </div>
      <footer>
        <button
          disabled={pending}
          onClick={() => {
            study({ restart_batch: attempts[0].batch_token })
            onJumpToCenter?.()
          }}
        >
          <RotateCcw aria-hidden /> {t('重新作答原卷', 'Retake original quiz')}
        </button>
        {space.material_space && <button disabled={pending} onClick={() => {
          study({restart_batch: attempts[0].batch_token, latest:true})
          onJumpToCenter?.()
        }}>{t('按最新题库出卷', 'Use latest question bank')}</button>}
        <p className="vf-result-note">{t('重复作答原题不增加掌握记录。', 'Repeating a question does not count toward mastery.')}</p>
      </footer>
    </section>
  )
}

type RecordProps = {
  paused: string
  pending: boolean
  study: (action: Action) => void
}

function HistoryRecord({
  record, space, independent, ...props
}: RecordProps & { space: Workbench; record: BatchResult['retests'][number]; independent?: boolean }) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const { attempt, prompt, options, feedback } = record
  return (
    <div className="vf-attempt">
      <div className="vf-result-note">
        {variantLabel(t, record, attempt.verification_status)}
        {independent && t(' · 首次独立答对', ' · First independent pass')}
        {attempt.hints_used > 0 && t(` · 提示 ${attempt.hints_used} 次`, ` · Hints used · ${attempt.hints_used}`)}
      </div>
      <p className="vf-question-prompt">{lesson(promptUnderTopic(prompt, attempt))}</p>
      <AttemptGrade attempt={attempt} grade={feedback} options={options.map(lesson)} {...props} />
      {feedback && !feedback.disputed && <WidgetText text={lesson(answerExplanation(t, attempt, feedback))} space={space} />}
      {feedback && <Reading citation={feedback.citation} />}
      <Scratchpad question={{ id: attempt.question_id, prompt }} />
    </div>
  )
}

export function PersonalHistory({ space, pending, study }: Omit<RecordProps, 'paused'> & { space: Workbench }) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  if (!space.personal_history?.length || !space.personal_summary) return null
  const { mastery } = space.personal_summary
  return (
    <details className="vf-personal-history">
      <summary>{t('查看个人作答记录', 'View my attempts')}</summary>
      <section aria-label={t('个人作答记录', 'My attempts')}>
        {space.personal_history.map(record => {
          const { batch_token, question_id, topic } = record.attempt
          const state = mastery[topic]
          return (
            <div className="review" key={batch_token + question_id}>
              <h2>{lesson(topic)} <span>{masteryLabel(t, state)}</span></h2>
              <HistoryRecord space={space} record={record} pending={pending} study={study} paused={t('待核对约定', 'Check convention')} />
            </div>
          )
        })}
      </section>
    </details>
  )
}

export function ResultsReview({
  space,
  result,
  pending,
  study,
}: {
  space: Workbench
  result: BatchResult
  pending: boolean
  study: (action: Action) => void
}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const { attempts, summary, feedback } = result
  const round = attempts[0].batch_token
  const questions = new Map(space.questions.map(q => [q.id, q]))
  const prior = result.retests.filter(({ attempt }) => attempt.round_token !== round)
  const card = space.practice
  const { queue, mastery } = summary
  const paused = pauseReason(t, result)
  const recordProps = { paused, pending, study }
  const sample = samples.get(space.domain.pack)
  useEffect(() => {
    void localDraft(space.id, null).catch(() => {})
  }, [space.id, round])

  if (card) {
    return <Practice key={card.batch_token} card={card} space={space} study={study} pending={pending} />
  }

  return (
    <article className="om-card" aria-label={t('学习区', 'Study area')}>
      <header className="vf-review-header">
        <h1>{t('逐题回顾', 'Review answers')}</h1>
        <button onClick={() => study({ study_mode: 'learn_then_test' })} disabled={pending}>
          <ArrowLeft aria-hidden />{t('回到讲解', 'Return to lesson')}
        </button>
      </header>
      {result.deleted_source_topics.map((topic) => (
        <p className="om-badge om-badge-warn self-start" key={topic}>
          {lesson(topic)} {t('· 题源已删除', '· Source removed')}
        </p>
      ))}
      {result.conflict && <Conventions conflict={result.conflict} pending={pending} study={study} />}
      {attempts.map((attempt, i) => {
        const question = questions.get(attempt.question_id)!
        const grade = feedback[i]
        const { topic } = attempt
        const records = result.retests.filter(
          (r) => r.attempt.topic === topic && r.attempt.round_token === round,
        )
        const evidence = summary.evidence[topic] ?? []
        const mastered = mastery[topic] === 'provisionally_mastered'
        const independent = ({ attempt }: BatchResult['retests'][number]) =>
          evidence.some(e => e.batch_token === attempt.batch_token && e.question_id === attempt.question_id)
        const shown = mastered ? records.filter(independent) : records
        const other = mastered ? records.filter(record => !independent(record)) : []
        const resume = space.pending_retests.includes(topic) && !queue.includes(topic)
        const needsRetest =
          queue.includes(topic) ||
          (records.length > 0 && mastery[topic] === 'verified_once' && !summary.skipped.includes(topic))
        const previous = result.previous.filter(
          (p) => p.attempt.question_id === attempt.question_id && p.attempt.topic === attempt.topic,
        )
        return (
          <section className="review" key={attempt.question_id} id={attempt.question_id} tabIndex={-1} aria-labelledby={'attempt-' + i}>
            <h2 id={'attempt-' + i}>
              {t(`第 ${i + 1} 题`, `Question ${i + 1}`)} · {lesson(attempt.topic)}
              {attempt.choice && <PracticeNumber previous={question.previous_attempts}/>}
              <span>{masteryLabel(t, mastery[attempt.topic])}</span>
            </h2>
            <p className="vf-question-prompt"><QuestionText text={lesson(promptUnderTopic(question.prompt, attempt))}/></p>
            <AttemptGrade
              attempt={attempt}
              grade={grade}
              options={question.options.map(lesson)}
              paused={paused}
              pending={pending}
              study={study}
            />
            {grade && <WidgetText text={lesson(answerExplanation(t, attempt, grade))} space={space} />}
            {curriculum && <curriculum.Review grade={grade} result={result} />}
            {grade && <Reading citation={grade.citation} />}
            {resume ? (
              <button
                className="self-start"
                aria-label={t('继续作答 · ', 'Resume · ') + lesson(topic)}
                disabled={pending}
                onClick={() => study({ practice: topic, round_token: round })}
              >
                {t('继续作答', 'Resume')} <ArrowRight aria-hidden />
              </button>
            ) : (
              needsRetest &&
              (result.missing_topics.includes(topic) ? (
                <MissingVariant topic={topic} space={space} pending={pending} study={study}
                  firstPass={mastery[topic] === 'verified_once' && records.some(independent)} />
              ) : (
                <button
                  className="primary self-start"
                  aria-label={t('补弱 · ', 'Review · ') + lesson(topic)}
                  disabled={pending}
                  onClick={() => study({ practice: topic, round_token: attempt.batch_token })}
                >
                  {t('补弱', 'Review')} <ArrowRight aria-hidden />
                </button>
              ))
            )}
            {result.doubts?.[question.id]?.map((note) => (
              <div key={note} className="grid gap-2">
                <p className="whitespace-pre-wrap">
                  <strong>{t('交卷前的疑问', 'Note before submission')}</strong> · {note}
                </p>
                {space.tutor_available && <Tutor space={space} doubt={note} />}
              </div>
            ))}
            {previous.length > 0 && (
              <details>
                <summary>{t('查看往期作答（', 'Previous attempts (')}{previous.length} {t('次）', ')')}</summary>
                {previous.map((p, index) => (
                  <section
                    className="vf-attempt"
                    role="group"
                    aria-label={t('往期作答', 'Previous attempt')}
                    key={p.attempt.batch_token}
                  >
                    <h3>{t(`第 ${index + 1} 次作答`, `Attempt ${index + 1}`)}</h3>
                    <p className="vf-question-prompt">{lesson(promptUnderTopic(p.prompt, p.attempt))}</p>
                    <AttemptGrade
                      attempt={p.attempt}
                      grade={p.feedback}
                      options={p.options.map(lesson)}
                      paused={paused}
                      pending={pending}
                      study={study}
                    />
                    <Scratchpad question={{ id: p.attempt.question_id, prompt: p.prompt }} />
                  </section>
                ))}
              </details>
            )}
            {records.length > 0 && (
              <details>
                <summary>{mastered ? t('展开两次独立正确记录', 'Show both independent passes') : t('查看复测记录', 'View retests')}</summary>
                <section aria-label={mastered ? t('掌握记录', 'Mastery history') : t('复测记录', 'Retest history')}>
                  {mastered && evidence.some(e => e.batch_token === round && e.question_id === question.id) && (
                    <div className="vf-attempt">
                      <p className="vf-question-prompt"><QuestionText text={lesson(promptUnderTopic(question.prompt, attempt))}/></p>
                      <strong>{t('首次独立答对', 'First independent pass')}</strong>
                      <AttemptGrade attempt={attempt} grade={grade} options={question.options.map(lesson)} {...recordProps} />
                    </div>
                  )}
                  {shown.map(record => (
                    <HistoryRecord space={space} key={record.attempt.batch_token} record={record}
                      independent={independent(record)} {...recordProps} />
                  ))}
                </section>
              </details>
            )}
            {other.length > 0 && (
              <details>
                <summary>{t('查看其他复测记录', 'View other retests')}</summary>
                <section aria-label={t('其他复测记录', 'Other retests')}>
                  {other.map(record => (
                    <HistoryRecord space={space} key={record.attempt.batch_token} record={record} {...recordProps} />
                  ))}
                </section>
              </details>
            )}
            <Scratchpad question={question} />
          </section>
        )
      })}
      {sample && attempts.length === 1 && feedback[0]?.citation.document_id === sample.documentId &&
        <button className="primary self-start" disabled={pending} onClick={() => study({ quiz_document: sample.documentId })}>
          {t('练习整章', 'Practice the chapter')}
        </button>}
      {prior.length > 0 && (
        <details>
          <summary>{t('查看往期变式（', 'Previous variants (')}{prior.length} {t('次）', ')')}</summary>
          {prior.map(record => (
            <section key={record.attempt.batch_token} role="group" aria-label={t('往期变式', 'Previous variant')} className="review">
              <h2>{lesson(record.attempt.topic)}</h2>
              <HistoryRecord space={space} record={record} {...recordProps} />
            </section>
          ))}
        </details>
      )}
    </article>
  )
}
