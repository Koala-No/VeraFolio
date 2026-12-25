import { Combobox } from './Popover'
import { fieldRadius } from './fieldRadius'
import { useLanguage, type Translate } from './language'
import { Eye, ImagePlus } from 'lucide-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { Clarifications, ModelConsent, QueuedMessages, TurnNavigator, useFollowups, useReply } from './Conversation'
import { request, tutorStream, type AskUser, type Citation, type TutorPreview, type Workbench } from './api'
import { useChatControls, ReplyLabel, useModelPrompt } from './ChatControls'
import { ChatImages, useChatAttachments, type Attachment } from './ChatAttachments'
import { AnswerMarkdown, ReaderMarkdown } from './AnswerMarkdown'
import { digest } from './study'
import type { ReplyInfo } from './providers'
import { Selectable } from './Selection'
import { DiagramBlocks } from './Widget'
import { Figures, locator, Reading } from './Reading'
import { markdown, markdownBody } from './markdown'
import { useDocuments } from './Materials'
import { Privacy } from './Privacy'
import { chatDraft, server } from './storage'
import { sharedGoal } from './persistence'
import './tutor.css'

function tutorError(error: Error, t: Translate, action: 'preview' | 'generate') {
  switch (error.message) {
    case '请先交卷。': return t('请先交卷。', 'Submit the quiz first.')
    case '题目为空或过长，请检查题卡。': return t(error.message, 'Check that the question contains 1 to 32,000 characters.')
    case '请先选择可用原文。': return t('请先选择可用原文。', 'Select a source in the current scope first.')
    case '请先核对教材约定。': return t('请先核对教材约定。', 'Check the textbook convention first.')
    case '请重新核对资料大纲。': return t('请重新核对资料大纲。', 'Review the source outline again.')
    case '请重新预览。':
    case '对话已失效，请重新预览。':
    case '资料或服务已变化，请重新预览。':
      return t('资料或模型已变化，请重新发送。', 'The source or model changed. Send again.')
    case '推理已耗尽输出额度，未生成正文。':
    case 'Reasoning used all output tokens. No answer was generated.':
      return t('推理已耗尽输出额度，未生成正文。', 'Reasoning used all output tokens. No answer was generated.')
    case '授权或资料已变化，生成已停止。':
    case 'Consent or materials changed. Generation stopped.':
      return t('授权或资料已变化，生成已停止。', 'Consent or materials changed. Generation stopped.')
    case '模型服务中断，请重试。':
    case 'Connection interrupted. Retry.':
      return t('模型服务中断，请重试。', 'Connection interrupted. Retry.')
    default: return action === 'preview'
      ? t('请检查模型设置和连接后重试。', 'Check the model settings and connection, then retry.')
      : t('生成中断，请检查模型和连接后重试。', 'Generation stopped. Check the model and connection, then retry.')
  }
}

export function Consent({ space }: { space: Workbench }) {
  const { t } = useLanguage()
  const client = useQueryClient()
  const revoke = useMutation({
    networkMode: 'always',
    mutationFn: () => request<void>('/' + space.id + '/tutor/consent', 'DELETE'),
    onSuccess: () => client.invalidateQueries({ queryKey: ['space', space.id] }),
  })
  return (
    <div className="om-panel-card">
      <div className="om-section-header flex-wrap">
        <span className="om-section-title">{t('空间级外发授权', 'Sharing consent')}</span>
        <span
          aria-live="polite"
          className={space.outbound_consent ? 'om-badge om-badge-ok' : 'om-muted-note'}
        >
          {space.outbound_consent ? t('本空间已授权外发', 'Authorized') : t('本空间尚未授权外发', 'Not authorized')}
        </span>
      </div>
      <p className="om-muted-note">
        {t('授权仅对当前空间生效。本地检索与已核验练习可离线使用。', 'Consent applies only to this space. Local search and verified practice work offline.')}
      </p>
      {space.outbound_consent && (
        <button className="self-start" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
          {t('撤销外发授权', 'Revoke consent')}
        </button>
      )}
      {revoke.error && <span role="alert">{t('未能撤销授权，请检查连接后重试。', 'Unable to revoke consent. Check your connection and retry.')}</span>}
    </div>
  )
}

type TutorProps = {
  space: Workbench; configure?: () => void; task?: 'summary' | 'rubric' | 'question'
  bankText?: string; figures?: Attachment[]
  prefill?: Ref<(text: string) => void>; initial?: string; doubt?: string; topic?: string
}

export function Tutor(props: TutorProps) {
  const { space } = props
  const stored = !props.bankText && props.initial === undefined && !props.task && !props.topic && !props.doubt
    ? chatDraft('space', space.id) : undefined
  const [draft, displayDraft] = useState(() => props.initial ?? stored?.read() ?? '')
  function setDraft(text: string) {
    stored?.save(text)
    displayDraft(text)
  }
  function sending(question: string) {
    displayDraft('')
    return stored?.sending(draft.trim() === question ? draft : question)
  }
  const session = useRef<(text: string) => void>(null)
  const { t } = useLanguage()
  useImperativeHandle(props.prefill, () => text => (session.current ?? setDraft)(text))
  const documents = useDocuments(space.id, false)
  if (useContext(Privacy)?.staleSources) return null
  if (!documents.isSuccess) return draft ? (
    <label>{t('资料暂不可用，追问已保留', 'Sources unavailable. Question retained')}
      <input className="max-w-full" readOnly value={draft} />
    </label>
  ) : null
  const version = JSON.stringify([props.bankText, space.domain, space.coverage, space.position, space.conflict?.active, documents.data])
  return <TutorSession key={version} {...props} prefill={session} draft={draft} setDraft={setDraft} sending={sending} />
}

function TutorSession({ space, task, bankText, figures, prefill, doubt, topic, draft, setDraft, sending, configure }: TutorProps & {
  draft: string
  setDraft: (text: string) => void
  sending: (question: string) => (() => void) | undefined
}) {
  const { t, output } = useLanguage()
  const controls = useChatControls(space.id, configure)
  const { role, mode, webSearch } = controls
  const images = useChatAttachments()
  const imageFile = useRef<HTMLInputElement>(null)
  const [backups, setBackups] = useState<number[]>([])
  const privacy = useContext(Privacy)
  const previewHost = privacy?.preview
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const refocus = () => (input.current ?? trigger.current)?.focus()
  const connect = useModelPrompt(refocus, configure)
  const review = useRef<HTMLElement>(null)
  const reply = useRef<HTMLElement>(null)
  const client = useQueryClient()
  const chat = !task && !topic
  const composer = chat && !doubt
  const currentGoal = chat ? sharedGoal() : undefined
  const [sourceScope, setSourceScope] = useState('unit')
  type Question = { question: string; attachments: Attachment[]; info: ReplyInfo; goal?: string }
  type Send = Question & { data: TutorPreview; approved: number[]; reviewed: boolean; sent?: () => void }
  const live = useReply()
  const followups = useFollowups()
  const [turns,setTurns] = useState<(Question & {
    text: string; cards: AskUser[]; context?: string; citations: Citation[]
  })[]>([])
  const complete = useRef<HTMLElement>(null)
  const focusReply = useRef(false)
  useEffect(()=>{
    if (focusReply.current && complete.current) {
      complete.current.focus({preventScroll: true})
      complete.current.scrollIntoView({block: 'start'})
    }
    focusReply.current = false
  },[turns])
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const generate = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async ({ data, approved, attachments, goal }: Send) => {
      if (chat && goal !== sharedGoal()) throw new Error('资料或服务已变化，请重新预览。')
      controller.current = new AbortController()
      const { signal } = controller.current
      const stream = live.start(signal, data.model)
      const result = await tutorStream(space.id, data.token, signal, stream.progress, stream.answer, stream.onAsk,
        approved, stream.onModel, attachments.map(image => image.url))
      signal.throwIfAborted()
      return { ...result, ...stream.result() }
    },
    onSuccess: (result, { question, attachments, info, goal, sent }) => {
      sent?.()
      if (!chat) return
      focusReply.current = !!reply.current?.contains(document.activeElement)
      setTurns(previous => [...previous, { ...result, question, attachments, goal, info: { ...info, model: result.model } }])
    },
    onError: (_, { question, attachments }) => {
      if (!composer) return
      if (draft || images.attachments.length || images.pending) followups.add(question, undefined, attachments)
      else {
        setDraft(question)
        images.restore(attachments)
      }
    },
    onSettled: () => {
      if (reply.current?.contains(document.activeElement)) reply.current.focus({preventScroll: true})
      void client.invalidateQueries({ queryKey: ['space', space.id] })
    },
  })
  const preview = useMutation({
    networkMode: 'always',
    gcTime: 0,
    // A space has one live token, even when several tutor panels are mounted.
    scope: { id: 'preview/' + space.id },
    onMutate: () => { generate.reset(); setBackups([]); privacy?.setPreviewToken() },
    onError: error => {
      if (error.message === '对话已失效，请重新预览。')
        setTurns(turns => turns.map(turn => ({ ...turn, context: undefined })))
    },
    mutationFn: async ({ question, attachments, info, goal }: Question) => {
      const hashes = await Promise.all(attachments.map(image => digest(image.url)))
      const previous = turns.at(-1)
      const data = await request<TutorPreview>('/' + space.id + '/tutor/preview', 'POST', {
        ...(topic ? { topic } : { query: question, task, bankText }),
        context: previous && previous.goal === goal ? previous.context : undefined,
        model_role: role,
        output_language: output,
        ...(info.mode && { mode: info.mode }),
        ...(info.webSearch && { web_search: true }),
        ...(goal && {study_goal: goal}),
        ...(composer && space.material_space && {source_scope: sourceScope}),
        ...(hashes.length > 0 && { image_hashes: hashes }),
      })
      if (controls.model && (data.provider !== controls.provider || data.model !== controls.model)) {
        void client.invalidateQueries({ queryKey: ['middleware', space.id] })
        throw new Error('资料或服务已变化，请重新预览。')
      }
      return data
    },
  })
  function dispatch(entry: Send) {
    if (composer) {
      entry.sent = sending(entry.question)
      images.clear()
      controls.resetSearch()
    }
    generate.mutate(entry)
    if (!entry.reviewed) refocus()
  }
  useEffect(() => {
    if (generate.isIdle && !preview.isIdle && !preview.isPending) preview.reset()
  }, [output, controls.model, controls.provider, mode, webSearch, images.attachments, currentGoal])
  const reviewed = preview.data?.token === privacy?.previewToken && preview.variables?.goal === currentGoal
  const data = reviewed || !generate.isIdle ? preview.data : undefined
  const pending = preview.isPending || generate.isPending
  function submit(inspect: boolean, value = topic ?? doubt ?? draft.trim(), attachments = images.attachments) {
    if (!space.tutor_available && configure) return connect.open()
    const question = value || t('请解释这张图片。','Explain this image.')
    if (generate.isPending) {
      followups.add(question, undefined, attachments)
      setDraft('')
      images.clear()
      return
    }
    if (data && generate.isIdle && !inspect) return dispatch({ ...preview.variables!, data, approved: backups, reviewed: true })
    const info: ReplyInfo = { model: controls.model ?? '', mode: chat ? mode : '', webSearch: chat && webSearch }
    const entry = { question, info, attachments, goal: chat ? sharedGoal() : undefined }
    preview.mutate(entry, {
      onSuccess: data => {
        privacy?.setPreviewToken(data.token)
        if (!inspect && !entry.goal && sourceScope === 'unit') dispatch({ ...entry, data, approved: [], reviewed: false })
      },
    })
  }
  function ask(text: string) {
    setDraft(text)
    if (generate.isIdle) preview.reset()
    input.current!.focus()
  }
  function resetConversation() {
    preview.reset()
    generate.reset()
    setTurns([])
    followups.clear()
  }
  useImperativeHandle(prefill, () => ask)
  useEffect(() => {
    if (!space.outbound_consent) {
      controller.current?.abort()
      resetConversation()
    }
  }, [space.outbound_consent])
  useEffect(() => {
    if (data && generate.isIdle && review.current) {
      review.current.focus({preventScroll: true})
      review.current.scrollIntoView({block:'start'})
    }
  }, [data])
  const passages = data && generate.isIdle && (
    <>
      <p>{t('服务提供方 ·', 'Provider ·')} {data.provider}</p>
      <p>{t('模型 ·', 'Model ·')} {data.model}</p>
      <p className="whitespace-pre-wrap">{topic ? t('生成变式', 'Generate variant') : t('问题', 'Question')} · {preview.variables!.question}</p>
      <ChatImages attachments={preview.variables!.attachments}/>
      {preview.variables!.goal && <p>{t('学习目标','Study goal')} · {preview.variables!.goal}</p>}
      {data.history.length > 0 && <details>
        <summary>{t('将一起发送的对话','Previous messages to share')} · {data.history.length}</summary>
        {data.history.map(({role,content},i)=><p key={i} className="whitespace-pre-wrap">
          <strong>{role === 'user' ? t('你','You') : t('回答','Assistant')} · </strong>{content}
        </p>)}
      </details>}
      {data.playbook && <pre className="whitespace-pre-wrap wrap-anywhere">{data.playbook}</pre>}
      <details>
        <summary>{t('资料清单', 'Source inventory')} · {data.manifest.count} · {data.manifest.index_health === 'ready'
          ? t('索引就绪', 'Index ready') : t('需要重建索引', 'Rebuild needed')}</summary>
        {data.manifest.documents.map(({ name, units, scan_pages }, i) =>
          <p key={i}>{name} · {units} {t('个单元', 'units')} · {scan_pages.length
            ? t('未解析页 ', 'Unparsed pages ') + scan_pages.join(', ') : t('已解析', 'Parsed')}</p>)}
      </details>
      {data.passages.map((source, index) => (
        <div key={index}>
          <h3>{source.document} · {locator(t, source)}</h3>
          <blockquote className="whitespace-pre-wrap">{source.passage}</blockquote>
        </div>
      ))}
    </>
  )
  return (
    <section className="tutor" aria-label={topic ? t('AI 出题', 'AI questions') : t('AI 辅导', 'AI tutor')}>
      {connect.prompt}
      <form
        ref={topic ? undefined : fieldRadius}
        className={topic ? undefined : 'tutor-compose'}
        onSubmit={(event) => {
          event.preventDefault()
          if (!preview.isPending && !images.pending) submit(!chat)
        }}
      >
        {(composer || figures) && images.preview}
        {!!figures?.length && !images.pending && !images.attachments.length &&
          <button type="button" disabled={pending} onClick={() => images.add(figures.map(({name, url}) => {
            const [header, bytes] = url.split(',')
            return new File([Uint8Array.from(atob(bytes), char => char.charCodeAt(0))], name,
              {type:header.slice(5, header.indexOf(';'))})
          }))}>{t('附上本题插图', 'Attach question figures')}</button>}
        {!doubt && !topic && (
          <label className="tutor-question">
            {t('向 AI 追问', 'Ask the tutor')}
            <input
              ref={input}
              required={!images.attachments.length}
              maxLength={500}
              pattern=".*\S.*"
              readOnly={preview.isPending || (generate.isPending && !composer)}
              value={draft}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat))
                  event.preventDefault()
              }}
              onPaste={event => {
                if (composer && event.clipboardData.files.length) {
                  event.preventDefault()
                  images.add(Array.from(event.clipboardData.files))
                }
              }}
              onChange={(event) => {
                setDraft(event.target.value)
                if (!generate.isPending) preview.reset()
              }}
            />
          </label>
        )}
        {!topic && space.tutor_available && (
          <>
            {composer && <>
              <input type="file" accept="image/jpeg,image/png,image/webp" hidden multiple ref={imageFile}
                onChange={event => {
                  images.add(Array.from(event.target.files!))
                  event.target.value = ''
                }}/>
              <button type="button" aria-label={t('添加图片','Add images')} title={t('添加图片','Add images')}
                onClick={() => imageFile.current!.click()}><ImagePlus aria-hidden/></button>
            </>}
            {composer && space.material_space && <Combobox aria-label={t('提问范围','Source scope')} value={sourceScope}
              onChange={value => { setSourceScope(value); resetConversation() }} options={[
                {value:'unit',label:t('当前内容','Current passage')},
                {value:'document',label:t('整份文件','This file')},
                {value:'workspace',label:t('学习范围内检索','Search study scope')},
              ]} />}
            {chat && controls.modePicker}
            {controls.modelPicker}
            {chat && controls.searchToggle}
            {!!turns.length && <button type="button" disabled={pending} onClick={resetConversation}>
              {t('清空对话上下文','Clear conversation context')}
            </button>}
            {!doubt && role === 'task' && [
              t('为本页拟标题', 'Name this page'),
              t('整理成闪卡', 'Format a flashcard'),
              t('修正排版', 'Fix formatting'),
            ].map(task => (
              <button type="button" key={task} disabled={pending} onClick={() => {
                setDraft(task)
                input.current!.focus()
                preview.reset()
              }}>{task}</button>
            ))}
          </>
        )}
        {chat && space.tutor_available && <button type="button" aria-label={doubt ? t('预览追问','Preview follow-up') : t('预览外发','Preview request')}
          title={t('查看上下文和备用模型','View context and backups')}
          disabled={pending || images.pending || !(doubt || draft.trim() || images.attachments.length)}
          onClick={() => submit(true)}><Eye aria-hidden/></button>}
        <button type="submit" disabled={preview.isPending || images.pending || (!composer && generate.isPending)} ref={trigger}>
          {topic
            ? space.material_space && space.cards.length ? t('生成本页变式', 'Generate a variant for this page') : t('生成新变式 · ', 'Generate a new variant · ') + topic
            : !chat ? t('预览外发', 'Preview request') : generate.isPending ? t('加入队列','Queue')
              : doubt ? t('发送追问','Send question') : t('发送','Send')}
        </button>
      </form>
      {preview.error && (
        <p role="alert">{tutorError(preview.error, t, 'preview')}</p>
      )}
      {passages && previewHost && createPortal(
        <section className="om-panel-card" aria-label={t('待外发片段', 'Passages to share')}>
          <h2>{t('待外发片段', 'Passages to share')}</h2>
          {passages}
          <p className="om-muted-note">{t('请回到「学习」确认或取消外发。', 'Return to Study to confirm or cancel.')}</p>
        </section>,
        previewHost,
      )}
      {data && passages && (
        <section className="tutor-preview" aria-label={t('外发预览', 'Request preview')} ref={review} tabIndex={-1}>
          <h2>{t('外发预览', 'Request preview')}</h2>
          {passages}
          <ModelConsent data={data} selected={backups} change={setBackups}/>
          <p>
            {data.passages.length
              ? t('确认后将发送以上请求、资料清单和原文片段。', 'Confirm to send the request, source inventory and passages above. ')
              : t('确认后将发送以上问题和资料清单。', 'Confirm to send the question and source inventory above. ')}
            {t('撤销授权可阻止后续外发，已发送的内容无法收回。', 'Revoking consent blocks future requests. Sent content cannot be recalled.')}
          </p>
          <div className="flex flex-wrap gap-x-2">
            <button
              onClick={() => {
                privacy?.setPreviewToken()
                preview.reset()
                refocus()
              }}
            >
              {t('取消外发', 'Cancel request')}
            </button>
            <button className="primary" onClick={() => dispatch({ ...preview.variables!, data, approved: backups, reviewed: true })}>
              {data.granted ? t('确认发送', 'Send') : t('授权并发送', 'Allow and send')}
            </button>
          </div>
        </section>
      )}
      {turns.length > 0 && <TurnNavigator questions={turns.map(turn=>turn.question)}>
        {turns.map((turn,i)=>{
          const latest = i===turns.length-1 && generate.isSuccess
          return <section className="detail" key={i} tabIndex={-1} ref={latest ? complete : undefined}
            aria-label={latest ? t('AI 回答','AI answer') : t('历史回答 ','Previous answer ') + (i+1)}>
            <div data-question tabIndex={-1} className="vf-question"><ChatImages attachments={turn.attachments}/>{turn.question}</div>
            <p role={latest ? 'status' : undefined}><ReplyLabel info={turn.info}/>{latest && t(' · 回答完成',' · Answer complete')}</p>
            <WidgetText answer text={turn.text} space={space} onPrompt={doubt ? undefined : ask}/>
            <Clarifications cards={turn.cards} draft={false} submit={followups.add}/>
            <CitedPassages citations={turn.citations} />
          </section>
        })}
      </TurnNavigator>}
      {data && generate.isError && controller.current?.signal.aborted ? (
        <p role="status">{t('已取消生成。', 'Generation cancelled. ')}{!topic && t('问题已保留。', 'Your question is saved.')}</p>
      ) : data && !generate.isIdle && !(chat && generate.isSuccess) && (
        <section className="detail" aria-label={topic ? t('变式生成', 'Variant generation') : t('AI 回答', 'AI answer')} ref={reply} tabIndex={-1}>
          {chat && generate.variables && !generate.error && <>
            <div className="vf-question"><ChatImages attachments={generate.variables.attachments}/>{generate.variables.question}</div>
            <ReplyLabel info={{ ...generate.variables.info, model: live.model || data.model }}/>
          </>}
          {!generate.error && (
            <p role="status">{generate.isPending ? live.progress : topic ? t('生成完成，正在打开练习…', 'Ready. Opening practice…') : t('回答完成', 'Answer complete')}</p>
          )}
          {generate.isPending && (
            <button
              autoFocus={generate.variables.reviewed}
              onClick={() => {
                controller.current?.abort()
                refocus()
              }}
            >
              {t('取消生成', 'Cancel generation')}
            </button>
          )}
          {generate.error ? (
            <>
              <p role="alert">{tutorError(generate.error, t, 'generate')}</p>
              {!composer && <button onClick={() => generate.mutate(generate.variables!)}>{t('重试生成', 'Retry generation')}</button>}
            </>
          ) : !topic && (
            <>
              <WidgetText answer text={live.text} space={space} onPrompt={doubt ? undefined : ask} />
              <Clarifications cards={generate.data?.cards ?? live.cards} draft={generate.isPending} submit={followups.add}/>
              {generate.data && <CitedPassages citations={generate.data.citations}/>}
            </>
          )}
        </section>
      )}
      {chat && <QueuedMessages busy={pending || !!passages} followups={followups}
        submit={(text, inspect, _, attachments = []) => {
          if ((draft.trim() || images.attachments.length) && !doubt) followups.add(draft, undefined, images.attachments)
          setDraft(text)
          images.clear()
          images.restore(attachments)
          submit(inspect, text, attachments)
        }}/>}
    </section>
  )
}

function CitedPassages({ citations }: { citations: Citation[] }) {
  const { t } = useLanguage()
  return citations.map((source, index) => <div key={index}>
    <h3>{source.citation_id && `[${source.citation_id}] `}{source.document} · {locator(t, source)}</h3>
    <Figures citation={source} />
    <Reading citation={source} />
  </div>)
}

export function WidgetText({ text, space, onPrompt, citation, offset, field, answer }: {
  answer?: boolean
  text: string; space: Workbench; onPrompt?: (text: string) => void
  citation?: Citation; offset?: number; field?: 'source' | 'body'
}) {
  const { t } = useLanguage()
  const [question, setQuestion] = useState<{ context: string; draft: string }>()
  const draft = question?.context === text ? question.draft : undefined
  const source = field === 'source' && citation && markdown.test(citation.document)
  const body = source ? markdownBody(text) : text
  const prompt = onPrompt ?? (draft => setQuestion({ context: text, draft }))
  return <>
    {answer ? <AnswerMarkdown text={text} onPrompt={prompt}/> :
      <DiagramBlocks text={body || text} onPrompt={prompt}>{(part, start) => {
        const prose = source && body
          ? <ReaderMarkdown text={part} first={!start} />
          : <p className="reader-prose whitespace-pre-wrap">{part}</p>
        if (!citation) return prose
        const from = (offset ?? 0) + Array.from(text.slice(0, text.length - (body || text).length + start)).length
        return <Selectable citation={citation} field={field} offset={from} markdownSource={source && body ? part : undefined}>{prose}</Selectable>
      }}</DiagramBlocks>}
    {draft && (space.tutor_available && !space.quiz_pending
      ? <Tutor key={draft} initial={draft} space={space} />
      : <label>{t('向 AI 追问', 'Ask the tutor')}<input readOnly value={draft} className="max-w-full" />
        {space.quiz_pending ? t('交卷后可追问。', 'Submit the quiz before asking.')
          : server ? t('请先在服务器配置模型。', 'Set up a model on the server first.')
          : t('请在「设置」的「模型与检索」中连接模型，再回到精读页追问。', 'Open Models and retrieval in Settings, connect a model and return to reading.')}</label>)}
  </>
}
