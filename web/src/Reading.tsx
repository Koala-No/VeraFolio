import { fieldRadius } from './fieldRadius'
import { curriculum } from './curriculum.ts'
import { englishLesson, lessonText } from './lessonText'
import { ZoomView } from './ZoomView'
import { ReaderDisplayControls } from './ReaderDisplay'
import { InkLayer } from './Ink'
import { useLanguage, type Translate } from './language'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { BookMarked, Lightbulb } from 'lucide-react'
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { AnswerMarkdown, QuestionText } from './AnswerMarkdown'
import { heading, isQuestionFile, markdown, markdownBody, questionPage } from './markdown'
import { digest, recallPassage } from './study'
import { readDrill, useDrillRecord, type DrillRecord } from './drillRecord'
import { SevenChoices, sevenChoices, sevenKey } from './packs/SevenChoices'
import { readStep, request, type Citation } from './api'
import { Privacy } from './Privacy'
import { Selectable } from './Selection'

export function locator(t: Translate, { page, label }: Pick<Citation, 'page' | 'label'>) {
  return label && label !== 'Page ' + page ? label : t(`第 ${page} 页`, `Page ${page}`)
}

export function readingTitle(t: Translate, citation: Citation) {
  const title = markdown.test(citation.document) && heading.exec(markdownBody(citation.page_text))
  if (title) return <QuestionText text={title[1]}/>
  return <>{citation.document}<span className="reader-location"> · {locator(t, citation)}</span></>
}

export function Figures({ citation }: { citation: Pick<Citation, 'document_id' | 'document' | 'page' | 'label' | 'figure_hashes'> }) {
  const { t } = useLanguage()
  const { space, staleSources } = useContext(Privacy)!
  if (staleSources) return null
  return citation.figure_hashes?.map((hash, i) => <Figure key={hash + i} pdf={/\.pdf$/i.test(citation.document)}
    path={`/${space}/documents/${citation.document_id}/pages/${citation.page}/figures/${hash}`}
    alt={citation.document + ' · ' + locator(t, citation) + ' · ' + t('插图 ', 'Figure ') + (i + 1)} />)
}

function Figure({ path, alt, pdf }: { path: string; alt: string; pdf: boolean }) {
  const [open, setOpen] = useState(false)
  const { t } = useLanguage()
  const image = useQuery({ queryKey: ['figure', path], queryFn: () => request<string>(path), gcTime: 0 })
  if (image.error) return <span role="alert">{t('无法读取插图，请刷新。', 'Refresh to reload this figure.')}</span>
  if (!image.data) return null
  const img = <img className="max-w-full h-auto my-2" src={image.data} alt={alt} />
  if (!pdf) return img
  return <>
    <button className="pdf-figure" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>{img}</button>
    {open && <PdfImageZoomOverlay path={path.replace('/figures/', '/crop/')} alt={alt} close={() => setOpen(false)} />}
  </>
}

function PdfImageZoomOverlay({ path, alt, close }: { path: string; alt: string; close: () => void }) {
  const { t } = useLanguage()
  const dialog = useRef<HTMLDialogElement>(null)
  const crop = useQuery({ queryKey: ['crop', path], queryFn: () => request<{src: string}>(path), gcTime: 0 })
  useEffect(() => { dialog.current!.showModal() }, [])
  return <dialog className="pdf-zoom" aria-label={alt} ref={dialog} onClose={close}>
    <div className="flex items-center justify-between gap-2">
      <strong>{alt}</strong>
      <button type="button" onClick={() => dialog.current!.close()}>{t('关闭','Close')}</button>
    </div>
    {crop.error ? <p role="alert">{t('无法读取插图，请刷新。','Refresh to reload this figure.')}</p>
      : crop.data ? <ZoomView><img draggable={false} className="w-full" src={crop.data.src} alt={alt} /></ZoomView>
      : <p role="status">{t('正在读取插图…','Loading figure…')}</p>}
  </dialog>
}

type SourceNote = { sourceNote?: RefObject<HTMLDetailsElement | null> }

function SourceAttempt({ space, record, numbers, text, answer, reference }: {
  space: string; record: DrillRecord; numbers?: string[]; text: string; answer?: string; reference: string
}) {
  const { t } = useLanguage()
  const {entry, completed, review, locked, change, restart, saving, graded} = useDrillRecord(space, record)
  const ready = numbers ? new Set(entry.answer.split(',').filter(Boolean)).size === 5 : !!entry.answer
  return <section className="grid gap-3 min-w-0" aria-label={t('原题自测','Source practice')}>
    <div className="flex flex-wrap items-center gap-2 om-muted-note">
      <span className="om-badge">{completed ? t(`已练 ${completed} 次`, `Practiced ${completed} times`) : t('未练习','New')}</span>
      <span>{t(`第 ${entry.attempt} 次练习`, `Practice ${entry.attempt}`)}</span>
      <span>{t('对照原题答案，不计入掌握度','Compare with the source key. No mastery credit.')}</span>
    </div>
    {numbers
      ? <SevenChoices numbers={numbers} value={entry.answer} onChange={answer => change({answer})}
          disabled={locked} keys={review ? sevenKey(text,numbers) : undefined}/>
      : <div role="group" aria-label={t('选择答案','Choose an answer')} className="flex gap-2 flex-wrap">
          {[...'ABCD'].map(value => <button key={value} type="button" className="min-w-11" disabled={locked}
            aria-pressed={value === entry.answer} onClick={() => change({answer:value})}>{value}</button>)}
        </div>}
    {saving.error && !review && <p role="alert">{t('未能保存草稿。','Could not save the draft.')}
      <button onClick={() => saving.mutate(entry)}>{t('重试','Retry')}</button>
    </p>}
    {review ? <>
      {!numbers && <p role="status">{entry.answer === answer ? t('与参考答案一致','Matches reference') :
        t('与参考答案不同','Differs from reference')} · {t('参考答案 ','Reference ')}{answer}</p>}
      {reference && reference !== answer && <AnswerMarkdown text={reference}/>}
      <button type="button" className="justify-self-start" onClick={restart}>{t('再练一次','Practice again')}</button>
    </> : <button type="button" className="primary justify-self-start" disabled={!ready || locked}
      onClick={() => graded.mutate(entry)}>{t('核对答案','Check answer')}</button>}
    {graded.error && <p role="alert">{t('作答未保存，请保留此页并重试。','Response not saved. Keep this page open and retry.')}</p>}
  </section>
}

export function QuestionReference({citation}: {citation:Citation}) {
  const {space} = useContext(Privacy)!
  const {document_id, page_text} = citation
  if (!markdown.test(citation.document) || !isQuestionFile(page_text)) return null
  return <Reference key={document_id} space={space} documentId={document_id} text={page_text}/>
}

function Reference({space, documentId, text:page_text}: {space:string; documentId?: string; text:string}) {
  const {t} = useLanguage()
  const question = questionPage(page_text)
  const numbers = !question.suspended ? sevenChoices(page_text) : undefined
  const practice = question.valid || !!numbers
  const previous = useQuery({
    queryKey:['source-drill',space,documentId,page_text], enabled:practice, gcTime:0, networkMode:'always',
    queryFn:async () => readDrill(space, await digest(['source',documentId,page_text])),
  })
  return <div className="source-reference">
    {previous.error ? <p role="alert">{t('无法读取上次作答。','Could not load the last response.')}
      <button onClick={() => previous.refetch()}>{t('重试','Retry')}</button>
    </p> : previous.data && <SourceAttempt key={previous.data.id} record={previous.data} space={space}
      numbers={numbers} text={page_text} answer={question.answer} reference={question.reference}/>}
    {question.suspended && <p>{t('题卡有待核内容，请核对原卷。','Check this item against the original paper.')}</p>}
    {question.reference ? <details key={page_text}>
      <summary>{t('查看参考答案','View reference answer')}</summary>
      <AnswerMarkdown text={question.reference}/>
    </details> : !practice && <p>{t('原题未提供答案。','No answer in source.')}</p>}
  </div>
}

export function SourceReview({ source, quiz, close, sourceNote, renderMarkdown }: SourceNote & {
  source: UseQueryResult<Citation>; quiz: boolean; close: () => void
  renderMarkdown: (unit: Citation, body:string) => ReactNode
}) {
  const { t } = useLanguage()
  const [answer, setAnswer] = useState<string>()
  const unit = source.data
  if (source.isPending) return <p role="status">{t('正在读取原文…', 'Loading source…')}</p>
  if (!unit || source.error) return <button onClick={close}>{t('无法读取原文，返回本章', 'Source unavailable. Return to chapter')}</button>
  const question = markdown.test(unit.document) && isQuestionFile(unit.page_text)
  const body = question ? unit.page_text.slice(0,
    unit.page_text.length - markdownBody(unit.page_text).length + questionPage(unit.page_text).passage.length) : unit.page_text
  const excerpt = quiz && !question ? recallPassage(markdown.test(unit.document) ? markdownBody(body) : body) : undefined
  const asking = excerpt && !answer
  const heading = <h1>{asking ? unit.document + ' · ' + locator(t, unit) : readingTitle(t, unit)}</h1>
  return <article className="om-card" aria-label={t('学习区', 'Study area')}>
    {asking && heading}
    {quiz && !question && <p>{excerpt ? t('原文回忆 · 仅供练习，不计入掌握记录。', 'Recall practice only. This does not affect mastery.')
      : t('本页没有可用于练习的正文。', 'This page has no passage to practice.')}</p>}
    {asking ? <form className="materials" onSubmit={event => {
      event.preventDefault()
      setAnswer(String(new FormData(event.currentTarget).get('answer')).trim())
    }}>
      <p className="whitespace-pre-wrap">{excerpt.text.slice(0, -excerpt.last.length)}____{excerpt.passage.slice(excerpt.text.length)}</p>
      <label>{t('补全原文', 'Complete the passage')}<textarea ref={fieldRadius} required name="answer" /></label>
      <button className="primary">{t('核对答案', 'Check answer')}</button>
    </form> : <>
      {answer && excerpt && <p role="status">{answer === excerpt.last
        ? t('与原文一致。', 'Exact match.') : t('请对照原文核对差异。', 'Compare your response with the passage.')}</p>}
      <InkLayer citation={unit} heading={<>{heading}<ReaderDisplayControls /></>}>
        {markdown.test(unit.document) ? renderMarkdown(unit,body) :
          <Selectable citation={unit}><p className="reader-prose whitespace-pre-wrap">{unit.page_text}</p></Selectable>}
      </InkLayer>
      <Figures citation={unit} />
      <QuestionReference citation={unit}/>
      <Reading citation={unit} sourceNote={sourceNote} />
    </>}
    <button onClick={close}>{t('返回本章', 'Return to chapter')}</button>
  </article>
}

function Step({ url }: { url: string }) {
  const { t } = useLanguage()
  const [text, setText] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    readStep(url, controller.signal).then(setText).catch(() => {
      if (!controller.signal.aborted) setText(t('推导加载失败，请收起后重试。', 'Unable to load the steps. Close and retry.'))
    })
    return () => controller.abort()
  }, [url])
  return <p role="status">{(text && t(text, englishLesson(text))) || t('正在加载推导…', 'Loading steps…')}</p>
}

export function CitedPage({ citation: { page_text, passage, document_id }, offset }: { citation: Citation; offset?: number }) {
  const { ui } = useLanguage()
  const { space } = useContext(Privacy)!
  if (!document_id && space === curriculum?.id && ui === 'en-US') {
    page_text = englishLesson(page_text)
    passage = englishLesson(passage)
    offset = undefined
  }
  const start = offset === undefined ? page_text.indexOf(passage) : Array.from(page_text).slice(0, offset).join('').length
  if (start < 0) return page_text
  return <>{page_text.slice(0, start)}<mark>{passage}</mark>{page_text.slice(start + passage.length)}</>
}

export function Reading({ url, citation, offset, sourceNote }: SourceNote & { url?: string; citation: Citation; offset?: number }) {
  const { t, ui } = useLanguage()
  const { space } = useContext(Privacy)!
  const [open, setOpen] = useState<'step' | 'citation' | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const scrollTop = useRef(0)
  function scroller(button: HTMLButtonElement) {
    const pane = button.closest<HTMLElement>('.om-scroll-pane')
    return pane && getComputedStyle(pane).overflowY === 'auto' ? pane : button.closest('main')!
  }
  function close() {
    const button = trigger.current!
    button.focus({ preventScroll: true })
    scroller(button).scrollTop = scrollTop.current
    setOpen(null)
  }
  function toggle(button: HTMLButtonElement, kind: 'step' | 'citation') {
    if (open === kind) return close()
    trigger.current = button
    scrollTop.current = scroller(button).scrollTop
    if (kind === 'citation' && sourceNote?.current) sourceNote.current.open = true
    setOpen(kind)
  }
  return (
    <section className="reading">
      <div className="flex gap-2 flex-wrap">
        {url && (
          <button aria-expanded={open === 'step'} onClick={(e) => toggle(e.currentTarget, 'step')}>
            <Lightbulb aria-hidden />
            {t('查看推导', 'View steps')}
          </button>
        )}
        <button className="om-view-source" aria-expanded={open === 'citation'} onClick={(e) => toggle(e.currentTarget, 'citation')}>
          <BookMarked aria-hidden />
          {t('回到原文', 'View source')}
        </button>
      </div>
      {open === 'step' && url && (
        <div className="detail">
          <Step url={url} />
          <button onClick={close}>{t('收起推导', 'Hide steps')}</button>
        </div>
      )}
      {open === 'citation' && (
        <section className="detail" aria-label={t('原文出处', 'Citation')}>
          <InkLayer citation={citation} heading={<><h2>{citation.document_id ? citation.document : lessonText(space, ui)(citation.document)}<span className="reader-location"> · {locator(t, citation)}</span></h2><ReaderDisplayControls /></>}>
            <Selectable citation={citation}>
              <p className="whitespace-pre-line mt-3">
                <CitedPage citation={citation} offset={offset} />
              </p>
            </Selectable>
          </InkLayer>
          <Figures citation={citation} />
          <button onClick={close}>{t('收起原文', 'Hide source')}</button>
        </section>
      )}
    </section>
  )
}
