import { ArrowLeft, BookOpen, ChevronDown, ChevronRight, ChevronUp } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Card } from './api'
import { ReaderMarkdown } from './AnswerMarkdown'
import { useLanguage } from './language'
import { heading, markdown, markdownBody } from './markdown'
import { Figures, locator, readingTitle } from './Reading'
import { DiagramBlocks } from './Widget'
import './ReadingNavigation.css'

type Navigation = {
  cards: Card[]
  pending: boolean
  select: (position: number) => void
}

export function ScopeDropdown({ trigger, dismiss, children, files, cards, position, pending, select }: Navigation & {
  trigger: RefObject<HTMLButtonElement | null>
  dismiss: () => void
  children: ReactNode
  files: Map<string, number[]>
  position: number
}) {
  const {t} = useLanguage()
  const panel = useRef<HTMLDivElement>(null)
  const currentSection = useRef<HTMLButtonElement>(null)
  const [directory, setDirectory] = useState<number>()
  useLayoutEffect(() => {
    const menu = panel.current!
    const first = menu.querySelector<HTMLElement>('button:enabled,summary') ?? menu
    first.focus({preventScroll: true})
  }, [])

  useLayoutEffect(() => {
    if (currentSection.current) currentSection.current.focus()
  }, [directory])

  useEffect(() => {
    function outside(event: Event) {
      const target = event.target as Node
      if (!trigger.current!.contains(target) && !panel.current!.contains(target)) dismiss()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [trigger, dismiss])

  const current = cards[position]?.citation?.document_id
  function file(indices: number[], active: boolean) {
    const index = active ? position : indices[0]
    const citation = cards[index].citation!
    const expanded = directory === indices[0]
    return <div className="om-scope-file" key={citation.document_id} role="group" aria-label={citation.document}>
      <button type="button" disabled={pending}
        aria-current={active ? 'location' : undefined} onClick={() => select(index)}>
        <BookOpen aria-hidden/>
        <span>{citation.document}<small>{locator(t, citation)}</small></span>
        <ChevronRight aria-hidden/>
      </button>
      {indices.length > 1 && <button type="button" aria-expanded={expanded}
        aria-controls={expanded ? 'om-scope-sections' : undefined}
        onClick={() => setDirectory(expanded ? undefined : indices[0])}>
        {t('章节', 'Sections')} · {indices.length}
        {expanded ? <ChevronUp aria-hidden/> : <ChevronDown aria-hidden/>}
      </button>}
      {expanded && <ol id="om-scope-sections">{indices.map(i => {
        const source = cards[i].citation!
        const title = markdown.test(source.document) && heading.exec(markdownBody(source.page_text))?.[1]
        return <li key={i}>
          <button type="button" aria-current={i === position ? 'location' : undefined}
            ref={i === position ? currentSection : undefined}
            disabled={pending} onClick={() => select(i)}>
            {title && <span>{title}</span>}
            <small>{locator(t, source)}</small>
          </button>
        </li>
      })}</ol>}
    </div>
  }
  return <div ref={panel} className="om-scope-panel" id="om-scope-panel"
    role="region" aria-label={t('学习范围', 'Study scope')} tabIndex={-1}>
    {current && files.has(current) && <nav aria-label={t('切换资料', 'Switch document')}>
      <h2>{t('当前资料', 'Current document')}</h2>
      {file(files.get(current)!, true)}
      {files.size > 1 && <h2>{t('其他资料', 'Other documents')}</h2>}
      {Array.from(files, ([id, indices]) => id !== current && file(indices, false))}
    </nav>}
    {children}
  </div>
}

export function ReadingNeighbors({ cards, indices, before, pending, select }: Navigation & {
  indices: number[]
  before?: boolean
}) {
  const {t} = useLanguage()
  const [count, setCount] = useState(3)
  const more = count < indices.length && <button type="button" className="om-more-sections"
    onClick={() => setCount(count + 3)}>
    {before ? <><ChevronUp aria-hidden/>{t('展开更多上文', 'Show earlier sections')}</> :
      <><ChevronDown aria-hidden/>{t('展开更多下文', 'Show later sections')}</>}
  </button>
  return <>
    {before && more}
    {(before ? indices.slice(-count) : indices.slice(0, count)).map(index => {
      const {body, citation} = cards[index]
      const source = citation!
      const md = markdown.test(source.document)
      const location = locator(t, source)
      return <section key={index} className="om-neighbor">
        <header>
          <h2>{readingTitle(t, source)}</h2>
          <button type="button" disabled={pending} onClick={() => select(index)}>
            <ArrowLeft aria-hidden/>{t('切到此段', 'Select section')}<span className="sr-only"> · {location}</span>
          </button>
        </header>
        <DiagramBlocks text={md ? markdownBody(body) : body}>{(part, start) => md
          ? <ReaderMarkdown text={part} first={!start}/>
          : <p className="reader-prose whitespace-pre-wrap">{part}</p>}
        </DiagramBlocks>
        <Figures citation={source}/>
      </section>
    })}
    {!before && more}
  </>
}
