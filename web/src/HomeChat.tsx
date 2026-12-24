import { fieldRadius } from './fieldRadius'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUp, ChevronDown, CircleDashed, ClipboardList, FileSearch, Lightbulb,
  Eye, ImagePlus, ListPlus, Map, Plug, Plus, Radical, Square, UserRound, WandSparkles,
} from 'lucide-react'
import { useLanguage } from './language'
import { Clarifications, ModelConsent, QueuedMessages, TurnNavigator, useFollowups, useReply, type ClarificationAnswers } from './Conversation'
import { modeInstruction, previewChat, type ChatMessage } from './providers'
import { AnswerMarkdown } from './AnswerMarkdown'
import { ChatImages, useChatAttachments } from './ChatAttachments'
import { ReplyLabel, useChatControls, useModelPrompt } from './ChatControls'
import { storageUnavailable, transaction } from './storage'
import { sharedGoal } from './persistence'
import { packs } from './packs/domain'
import { studyText } from './textFile'
import './HomeChat.css'

type Session = { id: string; updated: number; title: string; messages: ChatMessage[] }
type Preview = NonNullable<ReturnType<typeof previewChat>>
const historyKey = 'home-conversation'

export function useHomeChat({ configure, createFor }: { configure: () => void; createFor: (pack: string, importSources: boolean) => void }) {
  const { t, output } = useLanguage()
  const goal = sharedGoal()
  const [draft, setDraft] = useState('')
  const live = useReply()
  const followups = useFollowups()
  const [backups,setBackups] = useState<number[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const modes = [
    [Lightbulb, '解释', 'Explain'], [Radical, '解题', 'Solve'], [ClipboardList, '练习', 'Practice'],
    [Map, '规划', 'Plan'], [FileSearch, '研究', 'Research'],
  ] as const
  const controls = useChatControls()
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
  const current = sessions.find(s => s.id === active)
  const send = useMutation({
    gcTime: 0, networkMode: 'always',
    mutationFn: async ({ review, signal, approved }: { review: Preview; signal: AbortSignal; approved: number[] }) => {
      const stream = live.start(signal, review.model)
      await review.confirm(signal, approved, stream)
      const {text, cards, model} = stream.result()
      const info = { model, mode: review.mode, webSearch: review.webSearch }
      const messages: ChatMessage[] = [...review.previous, { role: 'user', content: review.query, attachments: review.attachments },
        { role: 'assistant', content: text, cards, info }]
      let id = current?.id ?? crypto.randomUUID()
      signal.throwIfAborted()
      const updated = Date.now()
      let title = current?.title ?? Array.from(messages[0].content).slice(0, 45).join('')
      await transaction('settings', 'readwrite', store => {
        const previous = store.get([historyKey, id])
        previous.onsuccess = () => {
          // Another tab may have added a turn while the model was answering.
          if (current && previous.result?.messages.length !== messages.length - 2) {
            id = crypto.randomUUID()
            title += ' · ' + Array.from(messages.at(-2)!.content).slice(0, 20).join('')
          }
          store.put({ id, updated, title, messages }, [historyKey, id])
        }
      })
      await history.refetch()
      return id
    },
    onSuccess: (id, { signal }) => {
      if (signal.aborted) return
      setActive(id)
    },
    onError: (error, { review, signal }) => {
      if (error.message === 'Provider changed') void client.invalidateQueries({ queryKey: ['middleware'] })
      if (!signal.aborted) restore(review)
    },
  })
  useEffect(() => () => request.current?.abort(), [])
  const inFlight = send.isPending ? send.variables.review : undefined
  useEffect(() => {
    const pane = latest.current?.closest('.vf-history')
    if (!pane) return
    function onScroll() {
      stick.current = pane!.scrollHeight - pane!.scrollTop - pane!.clientHeight < 60
    }
    pane.addEventListener('scroll', onScroll)
    return () => pane.removeEventListener('scroll', onScroll)
  }, [active, !!inFlight, !!preview])
  useEffect(() => {
    const pane = latest.current?.closest('.vf-history')
    if (pane && stick.current) pane.scrollTop = pane.scrollHeight
  }, [active, preview, current?.updated, inFlight, live.text, followups.queued])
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
    request.current?.abort()
    upload.reset()
    images.clear()
    stick.current = true
    controls.resetSearch()
    followups.clear()
    setPreview(null)
    setDraft('')
    setActive(id)
    setMode('')
    send.reset()
  }
  function dispatch(review: Preview, approved: number[]) {
    request.current = new AbortController()
    stick.current = true
    setDraft('')
    images.clear()
    setPreview(null)
    controls.resetSearch()
    send.mutate({ review, approved, signal: request.current.signal })
    input.current?.focus()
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
          <div className="vf-complete"><CircleDashed aria-hidden/>{info ? <ReplyLabel info={info}/> : t('完成','Done')}</div>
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
        if (event.target instanceof HTMLDivElement) input.current!.focus()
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
              setDraft(previous => previous ? previous + '\n' + text : text)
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
        <button title={attach} aria-label={attach} disabled={upload.isPending} onClick={() => file.current!.click()}><Plus aria-hidden/></button>
        <button title={addImage} aria-label={addImage} onClick={() => imageFile.current!.click()}><ImagePlus aria-hidden/></button>
        {controls.searchToggle}
        {!inFlight && <button title={inspect} aria-label={inspect} disabled={!canSend || !!preview}
          onClick={()=>submit(true)}><Eye aria-hidden/></button>}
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
    <div className="vf-tray" onChange={() => setPreview(null)}>
      {conversation && controls.modePicker}
      <button aria-label={stepLabel} title={stepLabel} aria-pressed={steps}
        onClick={() => { setPreview(null); setSteps(!steps) }}><WandSparkles aria-hidden/></button>
      <button aria-label={t('配置服务','Configure provider')} title={t('配置服务','Configure provider')} onClick={configure}><Plug aria-hidden/></button>
      {controls.modelPicker}
      <label><UserRound aria-hidden/><span>{t('偏好','Preferences')}</span>
        <select aria-label={t('回答偏好','Response preference')} value={style} onChange={e => setStyle(e.target.value)}>
          <option value="">{t('默认','Default')}</option>
          <option value="brief">{t('简洁','Concise')}</option>
          <option value="detail">{t('详细','Detailed')}</option>
        </select><ChevronDown aria-hidden/></label>
    </div>
    {!conversation && <div className="vf-modes" role="group" aria-label={t('回答模式','Answer mode')}>
      {modes.map(([Icon, zh, en]) => <button key={en} aria-pressed={mode === en}
        onClick={() => { setPreview(null); setMode(mode === en ? '' : en); input.current!.focus() }}>
        <Icon aria-hidden/>{t(zh, en)}
      </button>)}
    </div>}
  </div>
  return { active, sessions, select, conversation, composer }
}
