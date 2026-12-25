import { fieldRadius } from './fieldRadius'
import { lessonText, practiceExplanation } from './lessonText'
import { Scratchpad } from './Ink'
import { useLanguage, type Translate } from './language'
import { useMutation, useQueryClient, type UseMutateFunction } from '@tanstack/react-query'
import { ArrowUp, BookOpen, Check, ChevronDown, ChevronRight, CircleHelp, ListChecks, MessageSquarePlus, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AccessDenied,
  choiceKeys,
  request,
  type Action,
  type BatchResult,
  type DraftSubmission,
  type Question,
  type Workbench,
} from './api'
import { localDraft, server, unsavedSheet } from './storage'
import { QuestionText } from './AnswerMarkdown'
import { WidgetText } from './Tutor'
import { parseAnswer } from './ledger'
import { saveMessage, type SaveStatus, SyncStatus } from './Privacy'

function preview(t: Translate, question: Question, raw = '') {
  const answer = parseAnswer(raw, choiceKeys(question.options))
  if (!answer) return { invalid: true, label: t('无效', 'Invalid') }
  const { choice, confidence } = answer
  if (!choice) return { confidence, label: confidence === 'unknown' ? t('不会', 'I don’t know') : confidence === 'self_skipped' ? t('跳过', 'Skipped') : t('未答', 'Unanswered') }
  const uncertain = confidence === 'uncertain'
  return { choice, uncertain, label: uncertain ? choice + t(' 不确定', ' (unsure)') : choice }
}

type QuizProps = {
  space: Workbench
  pending: boolean
  study: UseMutateFunction<Workbench, Error, Action>
}

export function PracticeNumber({ previous = 0 }: { previous?: number }) {
  const { t } = useLanguage()
  return <span className="vf-practice-number">{previous > 0
    ? t(`已练 ${previous} 次 · 第 ${previous + 1} 次练习`, `Practiced ${previous} · Attempt ${previous + 1}`)
    : t('第 1 次练习', 'Attempt 1')}</span>
}

export function QuestionChoices({ question, lesson, selected, pick }: {
  question: Question
  lesson: (text: string) => string
  selected?: string
  pick: (key: string) => void
}) {
  const keys = choiceKeys(question.options)
  return question.options.map((option, i) => {
    const key = keys[i]
    const text = key === option ? '' : lesson(option)
    return (
      <label className="question-choice" key={key}>
        <input
          type="radio"
          name={question.id}
          value={key}
          aria-label={text ? key + ' · ' + text : key}
          checked={selected === key}
          onChange={() => pick(key)}
        />
        <span className="choice-key">{key}{text && '.'}</span>
        <span><QuestionText text={text}/></span>
        {selected === key && <Check aria-hidden />}
      </label>
    )
  })
}

function QuizHelp({ space, pending, study, question }: QuizProps & { question: Question }) {
  const { t, ui } = useLanguage()
  const { id } = question
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const help = useRef<HTMLButtonElement>(null)
  const assistance = useRef<HTMLElement>(null)
  const aid = space.assistance?.[id]
  const item = { batch_token: space.draft!.batch_token, question_id: id }
  return (
    <div className="quiz-help">
      {space.doubts?.[id]?.map((note) => (
        <p key={note} className="whitespace-pre-wrap">
          {t('已记录 ·', 'Saved ·')} {note}
        </p>
      ))}
      <div className="question-tools">
        <Scratchpad question={question} aid={aid || question.hints_used ? undefined : {
          pending,
          confirm: send => study({ ...item, confirm_aid: true, scratchpad: true }, { onSuccess: send }),
        }} />
        <button ref={trigger} aria-expanded={open} onClick={() => setOpen(!open)}>
          <MessageSquarePlus aria-hidden />
          {open ? t('收起疑问', 'Close note') : t('标记疑问', 'Add note')}
        </button>
        {!aid && (
          <button ref={help} aria-expanded={confirm} onClick={() => setConfirm(!confirm)}>
            <CircleHelp aria-hidden />
            {t('请求解答', 'Show solution')}
          </button>
        )}
      </div>
      {!!question.hints_used && !aid && <p role="status">{t('本题已转为辅助练习', 'This question now counts as assisted practice.')}</p>}
      {open && (
        <form
          className="detail"
          onSubmit={(event) => {
            event.preventDefault()
            const doubt = String(new FormData(event.currentTarget).get('doubt')).trim()
            if (!doubt) return
            study(
              { ...item, doubt },
              {
                onSuccess: () => {
                  setOpen(false)
                  trigger.current?.focus()
                },
              },
            )
          }}
        >
          <p>{t('疑问仅保存在当前学习空间，交卷后可随题查看。', 'This note stays in this space. Review it with the question after submission.')}</p>
          <textarea ref={fieldRadius}
            name="doubt"
            aria-label={t('本题疑问', 'Question note')}
            className="mt-2 w-full rounded-lg border bg-(--bg-surface) p-3"
            autoFocus
            required
            maxLength={500}
            disabled={pending}
          />
          <button disabled={pending}>{t('保存疑问', 'Save note')}</button>
        </form>
      )}
      {(aid || confirm) && (
        <section
          className="detail"
          aria-label={aid ? t('本题辅助解析', 'Assisted solution') : t('确认辅助练习', 'Confirm assisted practice')}
          aria-live="polite"
          tabIndex={-1}
          ref={assistance}
        >
          {aid ? (
            <>
              <strong>{t('已转为辅助练习 · 本题不计入掌握记录', 'Assisted practice · Excluded from mastery')}</strong>
              <p>{t('标准答案', 'Answer key')} {aid.answer}</p>
              <WidgetText
                text={practiceExplanation(space.id, ui, question, aid.explanation)}
                space={space}
              />
            </>
          ) : (
            <>
              <p>{t('确认后将显示答案与解法，操作不可撤销。本题不计入掌握记录，其他题仍可独立作答。', 'Revealing the answer and solution cannot be undone. This question will no longer count toward mastery. You can still solve the others independently.')}</p>
              <div className="flex flex-wrap gap-x-2">
                <button
                  autoFocus
                  disabled={pending}
                  onClick={() => {
                    setConfirm(false)
                    help.current?.focus()
                  }}
                >
                  {t('继续独立作答', 'Keep solving')}
                </button>
                <button
                  disabled={pending}
                  onClick={() => {
                    assistance.current?.focus()
                    study({ ...item, confirm_aid: true })
                  }}
                >
                  {t('确认转为辅助练习', 'Start assisted practice')}
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}

type LocalSave = { draft: DraftSubmission; unsaved?: DraftSubmission }

export function Quiz({
  space,
  pending,
  study,
  sheetHost = null,
  progressHost,
  onSubmitted,
}: QuizProps & {
  sheetHost?: HTMLElement | null
  progressHost?: HTMLElement | null
  onSubmitted?: () => void
}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const { questions } = space
  const [sheet, setSheet] = useState(space.draft?.sheet ?? '')
  const saved = useRef(space.draft!)
  const [status, setStatus] = useState<SaveStatus>('restoring')
  const syncing = useRef(Promise.resolve())
  const latest = useRef<DraftSubmission | undefined>(undefined)
  const mounted = useRef(false)
  const [previous, setPrevious] = useState<string>()
  const [conflict, setConflict] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const submitButton = useRef<HTMLButtonElement>(null)
  const client = useQueryClient()
  const submit = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      await syncing.current
      return request<BatchResult>('/' + space.id + '/submissions', 'POST', {
        ...saved.current,
        sheet,
        confirm_submission: true,
        confirm_blanks: confirmed,
      })
    },
    onSuccess: (result) => {
      client.setQueryData(['space', space.id], { ...space, draft: null, quiz_pending: false, result })
      if (result.missing_topics.length) void client.invalidateQueries({ queryKey: ['space', space.id] })
      onSubmitted?.()
    },
  })
  useEffect(() => {
    mounted.current = true
    function restore(draft: DraftSubmission, local: boolean) {
      latest.current = draft
      setSheet(draft.sheet)
      setConflict(draft.revision < saved.current.revision && draft.sheet !== saved.current.sheet)
      setStatus({ local })
    }
    const key = ['draft', space.id, saved.current.batch_token]
    const previousSave = !server && client.getQueryData<Promise<LocalSave>>(key)
    const memory = unsavedSheet(space.id, saved.current.batch_token)
    if (previousSave) {
      // Returning to a space can read the vault before the last queued edit reaches it.
      void previousSave.then(({ draft, unsaved }) => {
        if (!mounted.current) return
        if (draft.revision > saved.current.revision) saved.current = draft
        if (unsaved) restore(unsaved, false)
        else {
          setSheet(saved.current.sheet)
          setStatus('saved')
        }
        client.removeQueries({ queryKey: key })
      })
    } else if (!server) setStatus('saved')
    else if (memory) restore(memory, false)
    else localDraft(space.id)
      .then(async (local) => {
        if (!mounted.current) return
        const draft = local?.space.draft
        if (local?.pending && draft?.batch_token === saved.current.batch_token) {
          restore(draft, true)
        } else {
          if (!space.sprint) await localDraft(space.id, { space, pending: false })
          if (mounted.current) setStatus('saved')
        }
      })
      .catch(() => { if (mounted.current) setStatus({ local: false }) })
    return () => {
      mounted.current = false
      if (!server && latest.current) {
        client.setQueryData(key, syncing.current.then(() => ({ draft: saved.current, unsaved: latest.current })))
      }
    }
  }, [space.id])
  const tokens = sheet.split(/\r\n|[,，\r\n]/)
  const answers = questions.map((q, i) => preview(t, q, tokens[i]))
  const blanks = answers.some((answer) => answer.confidence === 'unanswered')
  const invalid = answers.findIndex((answer) => answer.invalid)
  const error =
    tokens.length > questions.length
      ? t(`第 ${questions.length + 1} 项超出题数`, `Entry ${questions.length + 1} exceeds the question count`)
      : invalid >= 0
        ? t(`第 ${invalid + 1} 项无法识别`, `Invalid entry at position ${invalid + 1}`)
        : ''

  function edit(value: string, undo = false) {
    setConflict(false)
    setPrevious(undo ? undefined : sheet)
    setSheet(value)
    setConfirmed(false)
    const change = { ...saved.current, sheet: value }
    latest.current = change
    const current = () => mounted.current && latest.current === change
    setStatus('saving')
    const local = localDraft(space.id, {
      space: { ...space, draft: change },
      pending: true,
    }).then(
      () => true,
      () => false,
    )
    syncing.current = syncing.current
      .then(async () => {
        const stored = await local
        if (latest.current !== change || (server && !mounted.current)) return
        if (!stored) return setStatus({ local: false })
        change.revision = saved.current.revision
        saved.current = await request<DraftSubmission>('/' + space.id + '/draft', 'PUT', change)
        if (!server && latest.current === change) {
          latest.current = undefined
          // Reopening a recently created space can mount from cache before the vault refetch completes.
          const draft = saved.current
          client.setQueryData<Workbench>(['space', space.id], cached =>
            cached?.draft?.batch_token === draft.batch_token && cached.draft.revision < draft.revision
              ? { ...cached, draft } : cached)
          if (mounted.current) setStatus('saved')
        } else if (current()) {
          await localDraft(space.id, { space: { ...space, draft: saved.current }, pending: false })
          if (!current()) return
          await client.refetchQueries({
            predicate: ({ queryKey, state }) =>
              state.status === 'error' && (queryKey[0] === 'spaces' || queryKey[0] === 'space'),
          })
          if (current()) setStatus('saved')
        }
      })
      .catch((error) => {
        if (!current()) return
        const reason = error instanceof TypeError ? 'network' : error instanceof AccessDenied ? 'access' : undefined
        setStatus({ local: !!server, reason })
      })
  }

  function pick(index: number, value: string) {
    tokens[index] = value
    edit(tokens.join(','))
  }

  // Keep unsaved edits in this component even when storage is disabled.
  if (space.sprint) return null
  if (status === 'restoring') return <p role="status">{saveMessage(t, status)}</p>
  const desktop = window.matchMedia('(min-width: 1100px)').matches
  const filled = answers.filter(answer => !answer.invalid && answer.confidence !== 'unanswered').length
  const sheetNav = (
    <nav id="answer-sheet" tabIndex={-1} className="quiz-sheet" aria-label={t('测验题号', 'Quiz questions')}>
      <header>
        <h2>

          <label htmlFor="sheet">{t('批量作答', 'Batch answers')}</label>
        </h2>
        <p role="status" className={typeof status === 'object' ? 'unsaved' : 'om-muted-note'}>
          {saveMessage(t, status)}
        </p>
      </header>
      <textarea ref={fieldRadius}
        id="sheet"
        aria-invalid={!!error}
        aria-describedby={error ? 'sheet-error' : 'sheet-help'}
        disabled={submit.isPending || conflict}
        value={sheet}
        maxLength={2048}
        rows={2}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(event) => {
          if (!desktop || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
          if (event.shiftKey || event.altKey || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!event.repeat) submitButton.current?.click()
        }}
      />
      {error && <p role="alert" id="sheet-error">{error}</p>}
      <div className="sheet-tools">
        <details>
          <summary>{t('输入格式', 'Input format')} <ChevronDown aria-hidden /></summary>
          <p id="sheet-help">{t('用逗号或换行分隔，留空表示稍后再答。选项后加 ? 表示不确定，单写 ? 表示不会。会做但想跳过时写「跳」。点题号返回题目。', 'Separate answers with commas or line breaks. Leave a blank to answer later. Add ? after an answer if unsure, or type ? alone if you don’t know. Select a question number to return to it or skip a question you already know.')}</p>
        </details>
        <button disabled={submit.isPending || previous === undefined} onClick={() => edit(previous!, true)}>
          <Undo2 aria-hidden /> {t('撤销', 'Undo')}
        </button>
      </div>
      {conflict ? (
        <>
          <p role="alert" className="whitespace-pre-wrap wrap-anywhere">
            {t('另一设备已更新答案。已同步的作答为', 'Another device changed your answers. Synced answers ·')} {saved.current.sheet || t('全部未答', 'All unanswered')}{t('。请核对后选择保留的版本。', '. Choose which version to keep.')}
          </p>
          <button id="sync-action" onClick={() => edit(saved.current.sheet)}>{t('采用已同步答案', 'Use synced answers')}</button>
          <button onClick={() => edit(sheet)}>{t('保留本机答案并同步', 'Sync local answers')}</button>
        </>
      ) : (
        typeof status === 'object' && <button id="sync-action" onClick={() => edit(sheet)}>{t('重试保存', 'Retry save')}</button>
      )}
      <div className="quiz-preview">
        {questions.map(({ id }, i) => (
          <a
            key={id}
            aria-label={t(`第 ${i + 1} 题`, `Question ${i + 1}`)}
            aria-describedby={'answer-' + id}
            href={'#' + id}
            className={answers[i].invalid ? 'invalid' : answers[i].confidence === 'unanswered' ? sheet ? 'missing' : 'blank' : ''}
          >
            <span>{questions.length === 1 ? t('第 1 题', 'Question 1') : i + 1}</span>
            <strong id={'answer-' + id}>{answers[i].confidence === 'unanswered' ? t('未答', 'Blank') : answers[i].label}</strong>
            {questions.length === 1 && (sheetHost ? <ChevronRight className="rotate-180" aria-hidden /> : <ArrowUp aria-hidden />)}
          </a>
        ))}
      </div>
      {submit.error && <p role="alert">{t('未收到交卷结果，答案已保留。请再次确认交卷。', 'No results received. Your answers are saved. Submit again.')}</p>}
      <footer>
        {blanks && (
          <label className="flex items-center gap-2 min-h-[44px] cursor-pointer">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            {t('确认留空', 'Leave unanswered')}
          </label>
        )}
        <button
          ref={submitButton}
          className="primary"
          aria-keyshortcuts={desktop ? 'Control+Enter Meta+Enter' : undefined}
          title={desktop ? 'Ctrl+Enter' : undefined}
          onClick={() => submit.mutate()}
          disabled={pending || submit.isPending || conflict || !!error || (blanks && !confirmed)}
        >
          {submit.isPending ? t('正在交卷…', 'Submitting…') : t('确认交卷', 'Submit quiz')}
        </button>
      </footer>
    </nav>
  )
  return (
    <>
      <SyncStatus label={t('答题卡', 'Answer sheet')} status={status} conflict={conflict} />
      {progressHost && createPortal(
        <nav className="quiz-progress" aria-label={t('作答进度', 'Quiz progress')}>
          <h2>{t('已填写', 'Completed')} {filled}/{questions.length}</h2>
          <progress value={filled} max={questions.length} aria-label={t('已填写', 'Completed')} />
          {questions.map(({ id }, i) => (
            <a key={id} href={'#' + id}>
              <span>{i + 1}</span>
              {answers[i].choice && !answers[i].uncertain ? t('已选 ', 'Selected ') + answers[i].choice : answers[i].label}
            </a>
          ))}
        </nav>,
        progressHost,
      )}
      <article className="om-card quiz-body" aria-label={t('学习区', 'Study area')}>
        <header className="quiz-header">
          <div>
            <h1>{t('章节测验', 'Chapter quiz')}</h1>
            {space.material_space && questions.every(q => !q.verification_status || q.verification_status === 'user_confirmed') && (
              <dl className="quiz-source"><dt>{t('题源', 'Source')}</dt><dd>{t('个人题库', 'My questions')}</dd></dl>
            )}
          </div>
          {!sheetHost && (
            <a className="quiz-jump" href="#answer-sheet">
              <ListChecks aria-hidden />
              {t('答题卡', 'Answer sheet')} {filled}/{questions.length}
            </a>
          )}
          {space.material_space ? <span className="om-muted-note">
            {t('闭卷测验 · 交卷后查看原文', 'Closed book · Sources unlock after submission')}
          </span> : <button
            aria-label={t('回到讲解', 'Return to lesson')}
            title={t('回到讲解', 'Return to lesson')}
            onClick={() => study({ study_mode: 'learn_then_test' })}
            disabled={pending || submit.isPending}
          >
            <BookOpen aria-hidden />
            <span>{t('回到讲解', 'Return to lesson')}</span>
          </button>}
        </header>
        {questions.map((question, index) => (
          <fieldset
            className="question"
            disabled={submit.isPending || conflict}
            key={question.id}
            id={question.id}
            tabIndex={-1}
          >
            <legend>
              <span>{index + 1}.</span> <QuestionText text={lesson(question.prompt)}/>
            </legend>
            <div className="question-meta">
              <PracticeNumber previous={question.previous_attempts}/>
              {question.verification_status === 'user_confirmed' && (
                <dl className="quiz-source"><dt>{t('答案来源', 'Key')}</dt><dd>{t('自行确认', 'Confirmed by you')}</dd></dl>
              )}
              {question.verification_status === 'unverified' && <span>{t('未核验 · 仅供练习', 'Unverified · Practice only')}</span>}
              {question.verification_status === 'rule_verified' && <span>{question.id.startsWith('exercise-')
                ? t('学科包应用题 · 规则核验通过', 'Subject pack · Rule verified') : t('规则核验通过', 'Rule verified')}</span>}
              <span aria-live="polite">
                {answers[index].choice && t('已选 ', 'Selected ')}
                {answers[index].label}
              </span>
            </div>
            <QuestionChoices question={question} lesson={lesson} selected={answers[index].choice} pick={key => pick(index, key)} />
            <div className="answer-flags">
              <button
                disabled={!answers[index].choice}
                aria-pressed={answers[index].uncertain ?? false}
                onClick={() => pick(index, answers[index].choice! + (answers[index].uncertain ? '' : '?'))}
              >
                {t('不确定', 'Unsure')}
              </button>
              {[[t('不会', 'I don’t know'), '?'], [t('会做，跳过', 'Skip (I know)'), '跳'], [t('稍后再答', 'Later'), '']].map(([label, value]) => (
                <button
                  key={value}
                  className={value === '' ? 'answer-later' : undefined}
                  aria-pressed={value ? answers[index].confidence === preview(t, question, value).confidence : undefined}
                  onClick={() => pick(index, value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <QuizHelp space={space} pending={pending} study={study} question={question} />
          </fieldset>
        ))}
        <footer className="quiz-footer">
          {!sheetHost && (sheet || status !== 'saved') && <span>{conflict ? t('请核对草稿', 'Check draft') : saveMessage(t, status)}</span>}
          <a href="#answer-sheet" className="quiz-jump">
            {sheetHost || questions.length > 1 ? t('回到答题卡', 'Back to answer sheet') : t('核对并交卷', 'Review and submit')}
            {sheetHost ? <ChevronRight aria-hidden /> : <ChevronDown aria-hidden />}
          </a>
        </footer>
      </article>
      {sheetHost ? createPortal(sheetNav, sheetHost) : sheetNav}
    </>
  )
}
