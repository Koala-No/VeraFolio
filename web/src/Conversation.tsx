import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Eye } from 'lucide-react'
import type { AskUser, TutorBudget, TutorPreview } from './api'
import { visibleText } from './modelRuntime'
import type { Attachment } from './ChatAttachments'
import type { ChatCard } from './providers'
import { useLanguage } from './language'
import './conversation.css'

export function ContextBudgetChip({ budget }: { budget: TutorBudget }) {
  const { t } = useLanguage()
  const name = t('上下文用量','Context budget')
  const parts = [
    [t('系统指令','System'), budget.system], [t('记忆','Memory'), budget.memory],
    [t('资料','Materials'), budget.materials], [t('消息','Messages'), budget.messages],
  ] as const
  const total = parts.reduce((n,[,size])=>n+size,0)
  const percent = total * 100 / budget.window
  return <details className="vf-budget" aria-label={name}>
    <summary>
      <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="2">
        <circle cx="8" cy="8" r="6.5" stroke="var(--border-strong)" />
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" pathLength="100" transform="rotate(-90 8 8)"
          strokeDasharray={Math.min(100,percent) + ' 100'}/>
      </svg>
      {name} · {percent.toFixed(1)}%
    </summary>
    <p>{t('预计使用','Estimated')} {total} / {budget.window} {t('词元','tokens')}</p>
    <dl>{parts.map(([label,size])=><div key={label}>
      <dt>{label}</dt><dd>{size} · {(total === 0 ? 0 : size * 100 / total).toFixed(1)}%</dd>
    </div>)}</dl>
  </details>
}

export function ModelConsent({ data, selected, change }: {
  data: Pick<TutorPreview,'budget'|'backups'>; selected: number[]; change: (indices:number[])=>void
}) {
  const { t } = useLanguage()
  return <>
    <ContextBudgetChip budget={data.budget}/>
    <p>{data.backups.length > 0 && t('仅在首次输出前可切换到勾选的备用模型。',
      'A selected backup can take over only before output begins. ')}
      {t('续写和重试会再次发送资料。','Retries and continuations resend the material.')}</p>
    {data.backups.map(({ provider, model }, i) => <label key={i} className="vf-choice">
      <input type="checkbox" checked={selected.includes(i)} onChange={event=>change(event.target.checked
        ? [...selected, i] : selected.filter(index => index !== i))} />
      <span>{t('允许备用模型', 'Allow backup')} · {provider} · {model}</span>
    </label>)}
  </>
}

export function TurnNavigator({ questions, children }: { questions: string[]; children: ReactNode }) {
  const { t } = useLanguage()
  const root = useRef<HTMLDivElement>(null)
  const [peek, setPeek] = useState<number>()
  function jump(index: number) {
    const turns = root.current!.querySelectorAll<HTMLElement>('[data-question]')
    const turn = turns[Math.max(0, Math.min(turns.length-1, index))]
    turn.focus({preventScroll:true})
    turn.scrollIntoView({block:'center'})
  }
  useEffect(() => {
    if (questions.length < 2) return
    function keydown(e: KeyboardEvent) {
      if (e.defaultPrevented || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        !['ArrowUp','ArrowDown'].includes(e.key) || e.isComposing) return
      const el = root.current!
      if (!el.getClientRects().length || document.querySelector('dialog[open]')) return
      const active = document.activeElement!
      const tutor = el.closest('.tutor')
      if (tutor && !tutor.contains(active) && document.querySelectorAll('.tutor .vf-turns').length > 1) return
      const index = Array.from(el.querySelectorAll('[data-question]')).indexOf(active)
      e.preventDefault()
      jump(e.key === 'ArrowUp' ? (index === -1 ? questions.length-1 : index-1) : index+1)
    }
    document.addEventListener('keydown',keydown)
    return () => document.removeEventListener('keydown',keydown)
  },[questions.length])
  return <div className="vf-turns" ref={root}>
    <div className="vf-turn-grid">
      {questions.length >= 3 && <nav aria-label={t('对话导航','Turn navigation')} className="vf-rail">
        <div onMouseLeave={()=>setPeek(undefined)}>
          {questions.map((text,i)=><button key={i} aria-label={t('跳到提问 ','Go to question ') + (i+1) + ' · ' + text.slice(0,100)}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onClick={()=>jump(i)}
            onFocus={()=>setPeek(i)} onBlur={()=>setPeek(undefined)} onMouseEnter={()=>setPeek(i)} />)}
        </div>
        {peek !== undefined && <span>{questions[peek]}</span>}
      </nav>}
      <div className="min-w-0">{children}</div>
    </div>
  </div>
}

export type ClarificationAnswers = { turn:number; callId:string; values:string[] }
type Followup = { text:string; choice?:ClarificationAnswers; attachments?: Attachment[] }

export function useFollowups() {
  const [queued,setQueued] = useState<Followup[]>([])
  return {
    queued,
    add: (text:string, choice?:ClarificationAnswers, attachments?: Attachment[])=>setQueued(previous=>[...previous,{text,choice,attachments}]),
    remove: (index:number)=>setQueued(previous=>previous.filter((_,i)=>i!==index)),
    clear: ()=>setQueued([]),
  }
}

export function QueuedMessages({ busy, followups, submit }: {
  busy: boolean; followups: ReturnType<typeof useFollowups>
  submit: (value: string, review: boolean, choice?: ClarificationAnswers, attachments?: Attachment[]) => void
}) {
  const { t } = useLanguage()
  const { queued, remove } = followups
  if (!queued.length) return null
  return <section className="vf-queue" aria-label={t('追问队列','Queued questions')}>
    {queued.map(({text,choice,attachments},i) => <div key={i}>
      <p>{text}{attachments?.length ? ' · ' + attachments.map(item => item.name).join(', ') : ''}</p>
      <span role="status">{busy ? t('等待回答完成','Waiting for reply to finish') : t('待发送','Ready to send')}</span>
      <div>
        <button onClick={()=>remove(i)}>{t('撤回','Withdraw')}</button>
        <button disabled={busy} aria-label={t('预览追问','Review question')} onClick={() => {
          submit(text, true, choice, attachments)
          remove(i)
        }}><Eye aria-hidden/></button>
        <button disabled={busy} onClick={() => {
          submit(text, false, choice, attachments)
          remove(i)
        }}>{t('发送追问','Send question')}</button>
      </div>
    </div>)}
  </section>
}

export function AskUserOptions({ card, draft, submit }: {
  card: ChatCard; draft: boolean; submit: (message:string, values:string[])=>void
}) {
  const { t } = useLanguage()
  const id = useId()
  const [answers, setAnswers] = useState<string[][]>(()=>card.questions.map(()=>[]))
  const [extra,setExtra] = useState<string[]>(()=>card.questions.map(()=>''))
  const [submitted,setSubmitted] = useState<string[]>()
  const sent = card.answers ?? submitted
  const values = answers.map((options,i)=>[...options,extra[i].trim()].filter(Boolean).join(', '))
  const message = values.map((value,i)=>(i+1)+'. '+value).join(' · ')
  if (sent) return <dl className="vf-options">
    {card.questions.map((q,i)=><div key={q.id}><dt>{q.prompt}</dt><dd>{sent[i]}</dd></div>)}
  </dl>
  return <form className="vf-options" onSubmit={e=>{
    e.preventDefault()
    submit(message,values)
    setSubmitted(values)
  }}>
    {draft && <p role="status">{t('正在核对提问…','Checking questions…')}</p>}
    {card.questions.map((q,i)=><fieldset key={q.id} disabled={draft}>
      <legend>{q.prompt}</legend>
      {q.options.map(option=><label className="vf-choice" key={option}>
        <input type={q.multi_select ? 'checkbox' : 'radio'} name={id+i} value={option}
          checked={answers[i].includes(option)} onChange={e=>{
            const checked = e.target.checked
            setAnswers(answers.map((row,j)=>i!==j ? row : !q.multi_select ? [option] :
              checked ? [...row,option] : row.filter(v=>v!==option)))
            if (!q.multi_select) setExtra(extra.map((v,j)=>i===j ? '' : v))
          }}/>
        <span>{option}</span>
      </label>)}
      {q.allow_free_text && <label className="vf-free-answer">
        <span className={q.options.length ? undefined : 'sr-only'}>{t('自行填写','Your answer')}</span>
        <input maxLength={480} value={extra[i]} onChange={e=>{
          setExtra(extra.map((v,j)=>i===j ? e.target.value : v))
          if (!q.multi_select) setAnswers(answers.map((row,j)=>i===j ? [] : row))
        }}/>
      </label>}
    </fieldset>)}
    {message.length > 500 && <p role="alert">{t('请将回答缩短到 500 字以内。','Shorten your answers to 500 characters.')}</p>}
    <button className="primary" disabled={draft || !values.every(Boolean) || message.length > 500}>
      {t('提交选择','Submit answers')}
    </button>
  </form>
}

export function useReply(normalize = visibleText) {
  const { t } = useLanguage()
  const [text,setText] = useState('')
  const [cards,setCards] = useState<AskUser[]>([])
  const [progress,setProgress] = useState('')
  const [model, setModel] = useState('')
  function start(signal:AbortSignal, initialModel: string) {
    let actualModel = initialModel
    setModel(initialModel)
    setText('')
    setCards([])
    setProgress(t('正在生成回答…','Generating reply…'))
    let body = ''
    const verified: AskUser[] = []
    return {
      answer(delta:string) {
        signal.throwIfAborted()
        body += delta
        setText(normalize(body).trim())
      },
      onAsk(card:AskUser, draft:boolean) {
        signal.throwIfAborted()
        if (draft) setCards(previous=>[...previous.filter(c=>c.call_id!==card.call_id),card])
        else verified.push(card)
      },
      onModel(name: string) {
        signal.throwIfAborted()
        actualModel = name
        setModel(name)
      },
      progress: setProgress,
      result: ()=>({ model: actualModel, text: normalize(body).trim(), cards: verified }),
    }
  }
  return { text, cards, progress, model, start }
}

export function Clarifications({ cards, draft, submit, turn }: {
  cards: ChatCard[]; draft: boolean; turn?: number; submit: (message:string, choice?:ClarificationAnswers)=>void
}) {
  return cards.map(card=><AskUserOptions key={JSON.stringify([draft,card.call_id,card.questions.length])}
    card={card} draft={draft} submit={(text,values)=>submit(text,
      turn === undefined ? undefined : {turn, callId:card.call_id, values})} />)
}
