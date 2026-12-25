import { Combobox } from './Popover'
import type { ReactNode } from 'react'
import { Flag } from 'lucide-react'
import { useLanguage, type Translate } from './language'
import { choiceKeys, type Action, type Attempt, type Grade } from './api'

function outcome(t: Translate, attempt: Attempt, grade: Grade) {
  if (grade.disputed) return t('异议处理中，暂不计分', 'Disputed · Scoring paused')
  if (attempt.solution_viewed && attempt.verification_status !== 'user_confirmed') return t('已查看解析', 'Solution viewed')
  if (attempt.confidence === 'unknown') return t('不会', 'I don’t know')
  if (attempt.confidence === 'self_skipped') return t('本轮跳过', 'Skipped this round')
  if (attempt.confidence === 'unanswered') return t('未答', 'Unanswered')
  if (!grade.correct) return t('答错', 'Incorrect')
  return attempt.confidence === 'uncertain' ? t('答对（不确定）', 'Correct (unsure)') : t('答对', 'Correct')
}

type ComparisonProps = {
  attempt: Attempt
  grade: Grade | null
  options: string[]
  paused: string
}

function optionText(options: string[], key: string) {
  const keys = choiceKeys(options)
  return keys === '√×' ? key : key + ' · ' + options[keys.indexOf(key)]
}

export function AnswerComparison({
  attempt, grade, options, paused, children,
}: ComparisonProps & { children?: ReactNode }) {
  const { t } = useLanguage()
  const { choice } = attempt
  const practice = attempt.verification_status === 'unverified'
  const scored = !practice && grade && !grade.disputed && choice && !attempt.solution_viewed
  return (
    <div role="group" aria-label={t('答案对比', 'Answer comparison')} className="vf-comparison">
      <div className="vf-outcome">
        {practice ? (
          <strong role="status">{t('仅供练习，不计分', 'Practice only · Ungraded')}</strong>
        ) : (
          <strong aria-live="polite" data-correct={scored ? grade.correct : undefined}>
            {grade ? outcome(t, attempt, grade) : paused + t('，暂停计分', ' · Scoring paused')}
          </strong>
        )}
        {children}
      </div>
      <div className="vf-answers">
        {choice && <p><span>{t('所选答案', 'Your answer')}</span> {optionText(options, choice)}</p>}
        {grade && <p><span>{practice ? t('参考答案', 'Suggested answer') : t('标准答案', 'Answer key')}</span> {optionText(options, grade.answer)}</p>}
      </div>
    </div>
  )
}

export function AttemptGrade({
  study, pending, ...comparison
}: ComparisonProps & { pending: boolean; study: (action: Action) => void }) {
  const { t } = useLanguage()
  const { attempt, grade, options } = comparison
  const { batch_token, question_id, choice, correct } = attempt
  if (!choice || !grade || attempt.verification_status === 'unverified') return <AnswerComparison {...comparison} />
  return (
    <>
      <AnswerComparison {...comparison}>
        <button
          disabled={pending}
          onClick={() => study({ batch_token, question_id, disputed: !grade.disputed })}
        >
          <Flag aria-hidden />
          {grade.disputed ? t('撤回异议', 'Withdraw dispute') : t('提出异议', 'Dispute answer')}
        </button>
      </AnswerComparison>
      {(correct !== grade.correct || grade.corrections.length > 0) && (
        <div className="vf-result-note">
          {t('交卷时', 'On submission · ')}{correct === null ? t('未判分', 'Ungraded') : correct ? t('判为答对', 'Correct') : t('判为答错', 'Incorrect')}
          {grade.corrections.length > 0 && <div>{t('答案更正记录', 'Answer corrections')} {grade.corrections.join(' → ')}</div>}
        </div>
      )}
      {grade.disputed && (
        <form
          className="vf-correction"
          onSubmit={(event) => {
            event.preventDefault()
            const corrected_answer = String(new FormData(event.currentTarget).get('answer'))
            study({ batch_token, question_id, disputed: false, corrected_answer })
          }}
        >
          <label>
            {t('更正答案', 'Correct answer key')}
            <Combobox name="answer" defaultValue="" disabled={pending} required options={[
              {value:'', label:t('选择核对后的答案','Choose the verified answer'),disabled:true},
              ...[...choiceKeys(options)].filter(key => key !== grade.answer).map(key => ({ value:key, label:optionText(options,key) })),
            ]} />
          </label>
          <p>{t('仅对当前学习空间内同一约定下的本题重新判分，原始作答记录保留。', 'Only this question will be regraded in this space under the same convention. Original attempts are preserved.')}</p>
          <button className="primary" disabled={pending}>
            {t('确认更正', 'Confirm correction')}
          </button>
        </form>
      )}
    </>
  )
}
