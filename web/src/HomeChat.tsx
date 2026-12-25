import { Combobox, Popover } from './Popover'
import { fieldRadius } from './fieldRadius'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { backToHome } from './studyNavigation'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { ArrowUp, Eye, ImagePlus, ListPlus, Plus, Square, WandSparkles, FileText } from 'lucide-react'
import { useLanguage } from './language'
import { Clarifications, ModelConsent, QueuedMessages, TurnNavigator, useFollowups, useReply, type ClarificationAnswers } from './Conversation'
import { modeInstruction, previewChat, type ChatMessage } from './providers'
import { AnswerMarkdown } from './AnswerMarkdown'
import { ChatImages, useChatAttachments } from './ChatAttachments'
import { ReplyLabel, useChatControls, useModelPrompt } from './ChatControls'
import { chatDraft, storageUnavailable, transaction } from './storage'
import { sharedGoal } from './persistence'
import { packs } from './packs/domain'
import { studyText } from './textFile'
import './HomeChat.css'

type Session = { id: string; updated: number; title: string; messages: ChatMessage[] }
type Preview = NonNullable<ReturnType<typeof previewChat>>
type ChatDraft = {
  text: string; attachments: Preview['attachments']; mode: Preview['mode']
  queued: ReturnType<typeof useFollowups>['queued']
}
const historyKey = 'home-conversation'

export function useHomeChat({ chatId, configure, createFor }: {
  chatId?: string; configure: () => void; createFor: (pack: string, importSources: boolean) => void
}) {
  const navigate = useNavigate()
  const router = useRouter()
  const { t, output } = useLanguage()
  const goal = sharedGoal()
  const owner = useRef(chatId)
  const stored = chatDraft(chatId ? 'chat' : 'home', chatId)
  const [draft, displayDraft] = useState(stored.read)
  function setDraft(text: string) {
    chatDraft(owner.current ? 'chat' : 'home', owner.current).save(text)
    displayDraft(text)
  }
  const live = useReply()
  const followups = useFollowups()
  const [backups,setBackups] = useState<number[]>([])
  const drafts = useRef(new Map<string | undefined, ChatDraft>())
  const [preview, setPreview] = useState<Preview | null>(null)
  const tools = useRef<HTMLButtonElement>(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const controls = useChatControls(undefined, configure)
  const { mode, setMode, webSearch } = controls
  const images = useChatAttachments()
  const imageFile = useRef<HTMLInputElement>(null)
  const client = useQueryClient()
  const [drag, setDrag] = useState(false)
  const [style, setStyle] = useState('')
  const [steps, setSteps] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const upload = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: async (source: File) => {
      if (!/\.(md|txt)$/i.test(source.name) || source.size > 65536) throw new Error('Invalid text file')
      return studyText(new Uint8Array(await source.arrayBuffer()), source.name)
    },
  })
  const request = useRef<AbortController | null>(null)
  const latest = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  const subject = draft.normalize('NFKC').toLowerCase()
  const pack = [...packs].find(([id, item]) => subject.includes(id) || item.name.some(name => subject.includes(name.toLowerCase())))
  const connect = useModelPrompt(() => input.current?.focus(), configure, {
    name: pack ? t(...pack[1].name) : '',
    create: importing => createFor(pack ? pack[0] : '', importing),
  })
  const history = useQuery({
    queryKey: [historyKey], gcTime: 0, enabled: !storageUnavailable,
    queryFn: async () => (await transaction<Session[]>('settings', 'readonly', store =>
      store.getAll(IDBKeyRange.bound([historyKey], [historyKey, []]))))!.sort((a,b) => b.updated - a.updated),
  })
  const sessions = history.data === undefined ? [] : history.data
  const current = sessions.find(s => s.id === chatId)
  const send = useMutation({
    gcTime: 0, networkMode: 'always',
    mutationFn: async ({ id, session, review, signal, approved, sent }: {
      id: string; session?: Session; review: Preview; signal: AbortSignal; approved: number[]
      sent: () => void
    }) => {
      const stream = live.start(signal, review.model)
      await review.confirm(signal, approved, stream)
      const {text, cards, model} = stream.result()
      const info = { model, mode: review.mode, webSearch: review.webSearch }
      const messages: ChatMessage[] = [...review.previous, { role: 'user', content: review.query, attachments: review.attachments },
        { role: 'assistant', content: text, cards, info }]
      signal.throwIfAborted()
      const updated = Date.now()
      let title = session?.title ?? Array.from(messages[0].content).slice(0, 45).join('')
      await transaction('settings', 'readwrite', store => {
        const previous = store.get([historyKey, id])
        previous.onsuccess = () => {
          // Another tab may have added a turn while the model was answering.
          if (previous.result?.messages.length !== session?.messages.length) {
            id = crypto.randomUUID()
            title += ' · ' + Array.from(messages.at(-2)!.content).slice(0, 20).join('')
          }
          store.put({ id, updated, title, messages }, [historyKey, id])
        }
      })
      sent()
      await history.refetch()
      return id
    },
    onSuccess: (id, { id: original, signal }) => {
      if (signal.aborted || id === original) return
      const previous = chatDraft('chat', original)
      chatDraft('chat', id).save(previous.read())
      previous.save('')
      owner.current = id
      void navigate({ to: '/chat/$chatId', params: { chatId: id }, replace: true })
    },
    onError: (error, { review, signal }) => {
      if (error.message === 'Provider changed') void client.invalidateQueries({ queryKey: ['middleware'] })
      if (!signal.aborted) restore(review)
    },
  })
  useEffect(() => () => request.current?.abort(), [])
  const inFlight = send.isPending ? send.variables.review : undefined
  useLayoutEffect(() => {
    if (owner.current === chatId) return
    request.current?.abort()
    const queued = inFlight ? [{ text: inFlight.query, attachments: inFlight.attachments }, ...followups.queued] : followups.queued
    if (draft || images.attachments.length || queued.length || mode) {
      drafts.current.set(owner.current, { text: draft, attachments: images.attachments, mode, queued })
    }
    owner.current = chatId
    const saved = drafts.current.get(chatId)
    drafts.current.delete(chatId)
    upload.reset()
    images.clear()
    stick.current = true
    controls.resetSearch()
    followups.clear()
    setPreview(null)
    send.reset()
    displayDraft(saved?.text ?? stored.read())
    setMode(saved?.mode ?? '')
    if (saved) {
      images.restore(saved.attachments)
      for (const item of saved.queued) followups.add(item.text, item.choice, item.attachments)
    }
  }, [chatId])
  useEffect(() => {
    const pane = latest.current?.closest('.vf-history')
    if (!pane) return
    function onScroll() {
      stick.current = pane!.scrollHeight - pane!.scrollTop - pane!.clientHeight < 60
    }
    pane.addEventListener('scroll', onScroll)
    return () => pane.removeEventListener('scroll', onScroll)
  }, [chatId, !!inFlight, !!preview])
  useEffect(() => {
    const pane = latest.current?.closest('.vf-history')
    if (pane && stick.current) pane.scrollTop = pane.scrollHeight
  }, [chatId, preview, current?.updated, inFlight, live.text, followups.queued])
  useEffect(() => { setPreview(null) }, [output, mode, controls.model, controls.provider, webSearch, goal])
  useEffect(() => {
    if (preview && preview.attachments.some(item => !images.attachments.includes(item))) setPreview(null)
  }, [images.attachments])
  function restore(review: Preview) {
    if (draft || images.attachments.length || images.pending) {
      followups.add(review.query, undefined, review.attachments)
    } else {
      setDraft(review.query)
      images.restore(review.attachments)
    }
  }
  function select(id: string | null) {
    if (id) void navigate({ to: '/chat/$chatId', params: { chatId: id } })
    else {
      setPreview(null)
      if (!backToHome(router.history)) void navigate({ to: '/' })
    }
  }
  function dispatch(review: Preview, approved: number[]) {
    const id = chatId ?? crypto.randomUUID()
    if (!chatId) {
      owner.current = id
      select(id)
    }
    request.current = new AbortController()
    stick.current = true
    const sent = chatDraft('chat', id).sending(draft.trim() === review.query ? draft : review.query)
    if (!chatId) stored.save('')
    displayDraft('')
    images.clear()
    setPreview(null)
    controls.resetSearch()
    send.mutate({ id, session: current, review, approved, signal: request.current.signal, sent })
    input.current?.focus({ preventScroll: true })
  }
  function submit(inspect = false, value = draft, choice?: ClarificationAnswers, attachments = images.attachments) {
    if (!inspect && preview && !choice && value === draft) return dispatch(preview, backups)
    if (send.isPending) {
      followups.add(value.trim(), choice, attachments)
      setDraft('')
      images.clear()
      return
    }
    const language = output === 'en-US' ? 'Respond in English.' : '请用中文回答。'
    const instructions = [language, modeInstruction(mode, output)]
    if (webSearch) instructions.push(output === 'en-US' ? 'Link to sources used in your answer.' : '请附上参考网页链接。')
    if (steps) instructions.push(output === 'en-US' ? 'Explain each step.' : '分步说明。')
    if (style === 'brief') instructions.push(output === 'en-US' ? 'Be concise.' : '请简洁回答。')
    if (style === 'detail') instructions.push(output === 'en-US' ? 'Give details.' : '请详细回答。')
    let previous = current ? current.messages : []
    if (choice) {
      const { turn, callId, values } = choice
      previous = previous.slice()
      const message = previous[turn]
      previous[turn] = { ...message, cards: message.cards!.map(card=>
        card.call_id === callId ? { ...card, answers:values } : card) }
    }
    const query = value.trim() || t('请解释这张图片。', 'Explain this image.')
    const next = previewChat(controls.role, instructions.filter(Boolean).join('\n'), previous, query, mode, webSearch, attachments)
    if (!next) {
      connect.open()
      return
    }
    if (!inspect && !next.goal) return dispatch(next, [])
    stick.current = true
    setDraft(value)
    setBackups([])
    send.reset()
    setPreview(next)
  }
  const conversation = current || preview || inFlight || followups.queued.length ? <div className="vf-messages">
    {current && <TurnNavigator key={current.id} questions={current.messages.filter(m=>m.role==='user').map(m=>m.content)}>
      {current.messages.map(({role,content,cards,info,attachments},i) => role === 'user' ?
        <div data-question tabIndex={-1} className="vf-question" key={i}>
          {attachments?.length ? <ChatImages attachments={attachments}/> : null}{content}
        </div> :
        <article key={i}>
          <div className="vf-complete">{info ? <ReplyLabel info={info}/> : t('完成','Done')}</div>
          {content && <AnswerMarkdown text={content}/>}
          {cards && <Clarifications cards={cards} turn={i} draft={false} submit={followups.add}/>}
        </article>)}
    </TurnNavigator>}
    {inFlight && <>
      <div className="vf-question"><ChatImages attachments={inFlight.attachments}/>{inFlight.query}</div>
      <p role="status"><ReplyLabel info={{ ...inFlight, model: live.model || inFlight.model }}/> · {live.progress}</p>
      {live.text && <article><AnswerMarkdown text={live.text}/></article>}
      <Clarifications cards={live.cards} draft submit={followups.add}/>
    </>}
    {preview && <section className="vf-review" aria-label={t('外发预览','Request preview')}>
      <h2>{t('外发预览','Request preview')}</h2>
      <p>{preview.endpoint} · <ReplyLabel info={preview}/></p>
      {preview.goal && <p>{t('学习目标','Study goal')} · {preview.goal}</p>}
      <ol>{preview.messages.map((message,i) =>
        <li key={i} aria-label={message.role === 'system' ? t('指令','Instructions') :
          message.role === 'user' ? t('提问','Question') : t('回答','Answer')}>
          {i === preview.messages.length - 1 ? preview.query : message.content}</li>)}</ol>
      <ChatImages attachments={preview.attachments}/>
      <ModelConsent data={preview} selected={backups} change={setBackups}/>
      <button onClick={() => setPreview(null)}>{t('取消', 'Cancel')}</button>
      <button className="primary" onClick={() => dispatch(preview, backups)}>{t('仅发送这一次', 'Send once')}</button>
    </section>}
    <QueuedMessages busy={send.isPending || !!preview} followups={followups} submit={(value, inspect, choice, attachments = []) => {
      if (draft.trim() || images.attachments.length) followups.add(draft, undefined, images.attachments)
      images.clear()
      if (inspect || goal || !controls.model) {
        setDraft(value)
        images.restore(attachments)
      }
      submit(inspect, value, choice, attachments)
    }}/>
    <div ref={latest}/>
  </div> : null
  const canSend = !upload.isPending && !images.pending && (!!draft.trim() || !!images.attachments.length) && history.isSuccess
  const attach = t('添加文本文件', 'Add a text file')
  const stepLabel = t('分步说明', 'Explain each step')
  const addImage = t('添加图片','Add images')
  const inspect = t('预览外发','Preview request')
  const action = inFlight ? t('加入队列','Queue') : t('发送','Send')
  const composer = <div className="vf-compose" data-compact={!!conversation}>
    {(storageUnavailable || history.isError) && <p role="alert">{t('无法读取本机对话。', 'Cannot access local conversations.')}</p>}
    {upload.isError && <p role="alert">{t('请选择不超过 64 KB 的 TXT 或 UTF-8 Markdown 文件。', 'Choose a TXT or UTF-8 Markdown file up to 64 KB.')}</p>}
    {send.isError && <p role="alert">{t('发送失败，已保留问题。请检查模型、图片支持和连接。', 'Message retained. Check the model, image support and connection.')}</p>}
    {connect.prompt}
    <div ref={fieldRadius} className="vf-compose-box" data-drag={drag}
      onClick={event => {
        if (event.target === event.currentTarget) input.current!.focus()
      }}
      onDragOver={event => {
        if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDrag(true) }
      }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag(false) }}
      onDrop={event => {
        event.preventDefault()
        setDrag(false)
        setPreview(null)
        images.add(Array.from(event.dataTransfer.files))
      }}>
      {images.preview}
      <textarea ref={input} rows={1} aria-label={t('输入问题', 'Message')} value={draft}
        onChange={e => { setPreview(null); setDraft(e.target.value) }}
        onPaste={event => {
          const files = Array.from(event.clipboardData.files)
          if (files.length) {
            event.preventDefault()
            setPreview(null)
            images.add(files)
          }
        }}
        placeholder={inFlight ? t('继续写下一条追问…','Write a follow-up…') : t('今天想了解什么？', 'How can I help you today?')}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            if (canSend && !event.repeat) submit()
          }
        }} />
      <div className="vf-compose-actions">
        <input type="file" hidden ref={file} aria-label={attach} accept=".md,.txt" onChange={event => {
          const source = event.target.files![0]
          if (source) {
            setPreview(null)
            upload.mutate(source, { onSuccess: text => {
              const previous = input.current?.value
              setDraft(previous ? previous + '\n' + text : text)
              input.current?.focus()
            } })
            event.target.value = ''
          }
        }}/>
        <input type="file" hidden multiple ref={imageFile} accept="image/png,image/jpeg,image/webp"
          onChange={e => {
            setPreview(null)
            images.add(Array.from(e.target.files!))
            e.target.value = ''
            input.current?.focus()
          }}/>
        <button type="button" className="vf-tool-btn" ref={tools} aria-label={t('附件与回答偏好','Attachments and preferences')}
          aria-expanded={toolsOpen} onClick={() => setToolsOpen(!toolsOpen)}><Plus aria-hidden/></button>
        {toolsOpen && <Popover anchor={tools} onDismiss={()=>setToolsOpen(false)} side="top" className="vf-compose-menu">
          <button type="button" onClick={() => {setToolsOpen(false); file.current!.click()}} disabled={upload.isPending}>
            <FileText aria-hidden/>{attach}</button>
          <button type="button" onClick={() => {setToolsOpen(false); imageFile.current!.click()}}>
            <ImagePlus aria-hidden/>{addImage}</button>
          {controls.searchToggle}
          <button type="button" aria-pressed={steps} onClick={() => { setPreview(null); setSteps(!steps) }}>
            <WandSparkles aria-hidden/>{stepLabel}</button>
          <label>{t('回答偏好','Response preference')}
            <Combobox value={style} onChange={value=>{setPreview(null);setStyle(value)}} options={[
              {value:'',label:t('默认','Default')},{value:'brief',label:t('简洁','Concise')},{value:'detail',label:t('详细','Detailed')},
            ]}/>
          </label>
          {!inFlight && <button type="button" disabled={!canSend || !!preview} onClick={()=>{setToolsOpen(false);submit(true)}}>
            <Eye aria-hidden/>{inspect}</button>}
        </Popover>}
        {controls.modePicker}
        {controls.modelPicker}
        {inFlight && <button title={t('停止','Stop')} aria-label={t('停止','Stop')} onClick={() => {
          request.current!.abort()
          restore(inFlight)
          send.reset()
          input.current?.focus()
        }}><Square aria-hidden fill="currentColor"/></button>}
        <button aria-label={action} title={action} onClick={()=>submit()} disabled={!canSend} className="vf-submit">
          {inFlight ? <ListPlus aria-hidden/> : <ArrowUp aria-hidden/>}
        </button>
      </div>
    </div>
  </div>
  return { current, sessions, select, conversation, composer }
}
