import { AnswerMarkdown } from './AnswerMarkdown'
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Layers, MessageCircle, Square, Volume2, X } from 'lucide-react'
import { useMutation } from '@tanstack/react-query'
import { request, type Citation } from './api'
import { fingerprint, type Anchor, type SelectionPreview, type SelectionRequest, type Thread } from './study'
import { Privacy } from './Privacy'
import { useLanguage } from './language'
import { server } from './storage'

export async function selectionRequest(path: string, payload: SelectionRequest, direct = false) {
  // Direct sends and the optional preview share the same single-use grant for this passage.
  if (direct) {
    const { preview } = await request<{ preview: SelectionPreview }>(path, 'POST', { ...payload, preview: true })
    return request<Thread>(path, 'POST', { ...payload, consent: preview })
  }
  return request<Thread | { preview: SelectionPreview }>(path, 'POST', payload)
}

function sourceRange(parent: HTMLElement, range: Range, source: string) {
  const parts = [...parent.querySelectorAll<HTMLElement>('[data-source-start]')].filter(node => range.intersectsNode(node))
  if (!parts.length) return
  function boundary(node: HTMLElement, container: Node, offset: number, start: boolean) {
    const from = Number(node.dataset.sourceStart)
    const to = Number(node.dataset.sourceEnd)
    // A rendered formula or escaped entity is one indivisible source fragment.
    if (!node.contains(container) || source.slice(from,to) !== node.textContent) return start ? from : to
    const prefix = document.createRange()
    prefix.selectNodeContents(node)
    prefix.setEnd(container, offset)
    return from + prefix.toString().length
  }
  const start = boundary(parts[0], range.startContainer, range.startOffset, true)
  const end = boundary(parts.at(-1)!, range.endContainer, range.endOffset, false)
  return { quote: source.slice(start,end), start: Array.from(source.slice(0,start)).length }
}

export function Selectable({ children, citation, offset = 0, field = 'source', markdownSource }: {
  children: ReactNode; citation?: Citation; offset?: number; field?: 'source' | 'body' | 'formula'; markdownSource?: string
}) {
  const { ui } = useLanguage()
  const ref = useRef<HTMLDivElement>(null)
  const { space, staleSources } = useContext(Privacy)!
  const [span, setSpan] = useState<{ quote: string; start: number; range: Range }>()
  useEffect(() => {
    setSpan(undefined)
    if (!citation || staleSources) return
    function select() {
      const selection = document.getSelection()
      if (!selection?.rangeCount || selection.isCollapsed) return
      const range = selection.getRangeAt(0)
      if (!ref.current!.contains(range.commonAncestorContainer)) {
        setSpan(undefined)
        return
      }
      if (markdownSource !== undefined) {
        const selected = sourceRange(ref.current!, range, markdownSource)
        if (!selected?.quote.trim()) return setSpan(undefined)
        setSpan({ quote: selected.quote, range: range.cloneRange(), start: offset + selected.start })
        return
      }
      const quote = range.toString()
      if (!quote.trim()) return
      const prefix = document.createRange()
      prefix.selectNodeContents(ref.current!)
      prefix.setEnd(range.startContainer, range.startOffset)
      setSpan({ quote, range: range.cloneRange(), start: offset + Array.from(prefix.toString()).length })
    }
    document.addEventListener('selectionchange', select)
    return () => document.removeEventListener('selectionchange', select)
  }, [space, ui, citation?.document_id, citation?.page, citation?.page_text, staleSources, offset, markdownSource])
  return <>
    <div className="contents" ref={ref}>{children}</div>
    {citation && span && !staleSources && <AnnotationPopover key={JSON.stringify([field, span.start, span.quote])}
      range={span.range} dismiss={() => setSpan(undefined)}
      citation={citation} anchor={{ quote: span.quote, start: span.start, field, document_id: citation.document_id ?? space, unit_index: citation.page }} />}
  </>
}

function AnnotationPopover({ anchor, citation, range, dismiss }: {
  anchor: Omit<Anchor, 'fingerprint'>; citation: Citation; range: Range; dismiss: () => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = panel.current!
    el.showPopover()
    const viewport = window.visualViewport!
    const drawer = matchMedia('(width < 768px)')
    const pane = el.closest<HTMLElement>('.om-pane-center, .om-pane-right')!
    function position() {
      const edge = viewport.offsetTop + viewport.height
      el.style.setProperty('--visible-height', viewport.height + 'px')
      el.style.setProperty('--keyboard', (innerHeight - edge) + 'px')
      if (drawer.matches) {
        const line = range.getClientRects()[0]
        if (!line) return dismiss()
        const start = Math.max(viewport.offsetTop, pane.getBoundingClientRect().top) + 8
        el.style.setProperty('--drawer-room', (edge - start - line.height - 8) + 'px')
        const end = edge - el.offsetHeight
        pane.style.setProperty('--drawer-inset', (innerHeight - end) + 'px')
        const selected = range.getBoundingClientRect()
        const lift = Math.min(selected.bottom - end + 8, selected.top - start)
        if (lift > 0) pane.scrollTop += Math.ceil(lift)
        el.querySelector('input:focus')?.scrollIntoView({ block: 'nearest' })
        return
      }
      const { left, right, top, bottom } = range.getBoundingClientRect()
      const above = top - viewport.offsetTop
      const below = edge - bottom
      el.style.setProperty('--selection-room', Math.max(above, below) + 'px')
      const x = (left + right - el.offsetWidth) / 2
      const y = top - el.offsetHeight - 8
      const clamp = (n: number, origin: number, room: number) => Math.max(origin + 8, Math.min(n, origin + room - 8))
      el.style.left = clamp(x, viewport.offsetLeft, viewport.width - el.offsetWidth) + 'px'
      el.style.top = clamp(above < below && y < viewport.offsetTop + 8 ? bottom + 8 : y, viewport.offsetTop, viewport.height - el.offsetHeight) + 'px'
    }
    function scroll() { if (!drawer.matches) position() }
    let touch: number | undefined
    function outside(e: PointerEvent) {
      if (el.contains(e.target as Node)) return
      if (e.pointerType === 'touch') touch = e.pointerId
      else dismiss()
    }
    function endTouch(e: PointerEvent) {
      if (e.pointerId !== touch) return
      touch = undefined
      if (e.type === 'pointerup') dismiss()
    }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') dismiss() }
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(position)
    })
    observer.observe(el)
    // A pane can resize without changing the viewport or the width of the text column.
    for (let node = range.commonAncestorContainer.parentElement; node; node = node.parentElement) {
      observer.observe(node)
    }
    position()
    viewport.addEventListener('resize', position)
    document.addEventListener('scroll', scroll, true)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('pointerup', endTouch)
    document.addEventListener('pointercancel', endTouch)
    document.addEventListener('keydown', escape)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      pane.style.removeProperty('--drawer-inset')
      viewport.removeEventListener('resize', position)
      document.removeEventListener('scroll', scroll, true)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('pointerup', endTouch)
      document.removeEventListener('pointercancel', endTouch)
      document.removeEventListener('keydown', escape)
      el.hidePopover()
    }
  }, [range])
  const { quote } = anchor
  const { space, tutorAvailable } = useContext(Privacy)!
  const { t, output } = useLanguage()
  const [query, setQuery] = useState('')
  const [history, setHistory] = useState<Thread>()
  const [preview, setPreview] = useState<SelectionPreview>()
  useEffect(() => setPreview(undefined), [output, tutorAvailable])
  const thread = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: async ({ direct, ...action }: Omit<SelectionRequest, 'anchor' | 'output_language'> & { direct?: boolean }) =>
      selectionRequest('/' + space + '/study/selection', {
        ...action, output_language: output, anchor: { ...anchor, fingerprint: await fingerprint(citation) },
      }, direct),
    onMutate: () => setPreview(undefined),
    onSuccess: (result, action) => {
      if ('preview' in result) return setPreview(result.preview)
      setHistory(result)
      if (action.query) setQuery('')
    },
  })
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  const [open, setOpen] = useState(false)
  const language = /\p{Script=Han}/u.test(quote) ? 'zh-CN' : /[a-z]{3,}/i.test(quote) ? 'en-US' : output
  function localVoice() {
    const voices = speechSynthesis.getVoices().filter(voice => voice.localService)
    return voices.find(voice => voice.lang === language) ?? voices.find(voice => voice.lang.slice(0, 2) === language.slice(0, 2))
  }
  useEffect(() => {
    if (!window.speechSynthesis) return
    function refresh() {
      if (localVoice()) setError(false)
    }
    speechSynthesis.addEventListener('voiceschanged', refresh)
    refresh()
    return () => speechSynthesis.removeEventListener('voiceschanged', refresh)
  }, [language])
  useEffect(() => () => { if (playing) speechSynthesis.cancel() }, [playing])
  function read() {
    if (playing) return setPlaying(false)
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return setError(true)
    const voice = localVoice()
    if (!voice) return setError(true)
    const speech = new SpeechSynthesisUtterance(quote)
    speech.lang = voice.lang
    speech.voice = voice
    speech.onend = () => setPlaying(false)
    speech.onerror = event => {
      setPlaying(false)
      if (!['canceled', 'interrupted'].includes(event.error)) setError(true)
    }
    setError(false)
    setPlaying(true)
    speechSynthesis.speak(speech)
  }
  return <div popover="manual" ref={panel} className="annotation" role="group" aria-label={t('选区操作', 'Selection actions')}>
    <button type="button" className="drawer-grip" aria-label={t('下拉关闭','Drag down to close')} onClick={dismiss}
      onPointerDown={e => {
        drag.current = e.clientY
        if (e.currentTarget.hasPointerCapture(e.pointerId) || e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        if (drag.current !== null) panel.current!.style.translate = '0 ' + Math.max(0, e.clientY - drag.current) + 'px'
      }}
      onPointerCancel={() => { drag.current = null; panel.current!.style.translate = '' }}
      onPointerUp={e => {
        if (drag.current !== null && e.clientY - drag.current > 56) dismiss()
        drag.current = null
        panel.current!.style.translate = ''
      }} />
    <div className="annotation-tools">
      <button aria-expanded={open} onClick={() => {
        if (!open && !thread.isPending) thread.mutate({})
        setOpen(!open)
      }}><MessageCircle aria-hidden />{t('微追问', 'Little Tutor')}</button>
      <button onClick={read}>{playing ? <Square aria-hidden /> : <Volume2 aria-hidden />}{playing ? t('停止', 'Stop') : t('朗读', 'Read aloud')}</button>
      <button disabled={thread.isPending || history?.saved} onClick={() => thread.mutate({ flashcard: true })}>
        <Layers aria-hidden />{history?.saved ? t('已转闪卡', 'Saved to cards') : t('转闪卡', 'Make flashcard')}
      </button>
      <button aria-label={t('关闭选区操作','Close selection actions')} onClick={dismiss}><X aria-hidden /></button>
    </div>
    {error && <p role="alert">{t('朗读不可用，请检查系统是否已安装该语言的本地语音。', 'Read aloud needs an on-device voice for this language. Check your system voices.')}</p>}
    {thread.error && <p role="alert">{thread.error.message === '请先核对教材约定。'
      ? t('请先核对教材约定。', 'Check the textbook convention first.')
      : thread.variables.direct || thread.variables.consent || thread.variables.preview
        ? t('请检查模型连接和选段后重试。', 'Check the model connection and selection, then retry.')
        : t('请刷新原文，重新选择后重试。', 'Refresh the source and select the passage again.')}</p>}
    {open && <section className="annotation-thread tutor" aria-label={t('划词微追问', 'Selection thread')}>
      <blockquote className="om-cite-quote">{quote}</blockquote>
      {history?.turns.map(turn => <div key={turn.id} className="annotation-turn">
        <strong>{turn.query}</strong>
        <span className="om-muted-note">{turn.model ? t('模型回答', 'Model response') : t('本页摘录', 'Page excerpt')}</span>
        {turn.model ? <AnswerMarkdown text={turn.answer}/> : <p className="whitespace-pre-wrap">{turn.answer}</p>}
      </div>)}
      <form className="follow-up" onSubmit={event => {
        event.preventDefault()
        thread.mutate({ query: query.trim() })
      }}>
        <label>{t('选段疑问', 'Question about the selection')}
          <input value={query} onChange={e => {
            setQuery(e.target.value)
            setPreview(undefined)
          }} required maxLength={500} readOnly={thread.isPending} />
        </label>
        <button disabled={!query.trim() || thread.isPending}>{t('查本页', 'Search this page')}</button>
      </form>
      {!tutorAvailable && <p className="om-muted-note">{server
        ? t('查本页不使用模型。AI 追问需在服务器配置模型。', 'Page search works without a model. Set up a model on the server for AI answers.')
        : t('查本页不外发。需要 AI 追问，可在「设置」的「模型与检索」中连接模型。', 'Page search stays on this device. For AI answers, open Models and retrieval in Settings.')}</p>}
      {tutorAvailable && (preview && preview.output_language === output ? <SelectionConsent
        preview={preview} cancel={() => setPreview(undefined)}
        send={() => thread.mutate({ query: query.trim(), consent: preview })} /> : <div className="flex flex-wrap gap-2">
        <button disabled={!query.trim() || thread.isPending} onClick={() => thread.mutate({ query: query.trim(), preview: true })}>
          {t('预览选段外发', 'Preview sharing')}
        </button>
        <button className="primary" disabled={!query.trim() || thread.isPending}
          onClick={() => thread.mutate({ query: query.trim(), direct: true })}>{t('发送给 AI', 'Send to AI')}</button>
      </div>)}
    </section>}
  </div>
}

export function SelectionConsent({ preview, cancel, send }: {
  preview: SelectionPreview; cancel: () => void; send: () => void
}) {
  const { t } = useLanguage()
  return <div className="grid gap-2">
    <p>{preview.provider} · {preview.model} · {preview.output_language}</p>
    <p>{preview.note ? t('发送以下指令、选段、笔记和问题', 'Send these instructions, quote, note and question')
      : preview.playbook ? t('发送以下技能、选段和问题', 'Send these instructions, quote and question')
      : t('仅发送以下选段和问题', 'Send only this quote and question')}</p>
    {preview.playbook && <pre className="whitespace-pre-wrap wrap-anywhere">{preview.playbook}</pre>}
    <blockquote>{preview.quote}</blockquote>
    {preview.note && <section><h4>{t('笔记','Note')}</h4><p className="whitespace-pre-wrap">{preview.note}</p></section>}
    <p>{preview.query}</p>
    <div className="flex flex-wrap gap-2">
      <button onClick={cancel}>{t('取消外发', 'Cancel request')}</button>
      <button className="primary" onClick={send}>
        {t('仅发送本次', 'Allow once')}
      </button>
    </div>
  </div>
}
