import { memo, useRef, useState, type ReactNode } from 'react'
import { Copy } from 'lucide-react'
import Markdown, { type Components, type AllowElement, type ExtraProps } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { useLanguage } from './language'
import { codeFence } from './markdown'
import { DiagramBlocks } from './Widget'
import 'katex/dist/katex.min.css'
import './reader.css'
import './AnswerMarkdown.css'

// Markdown otherwise consumes TeX brackets as escapes. Leave literal code alone.
function mathDelimiters(text: string) {
  let fence = ''
  let delta = 0
  const edits: [number, number][] = []
  const value = text.replace(/[^\r\n]+/g, (line, base) => {
    const previous = fence
    fence = codeFence(line, fence)
    if (previous || fence || /^(?: {4}|\t)/.test(line)) return line
    return line.replace(/(`+).*?\1|\\[\\$]|\\\((.+?)\\\)|\\\[|\\\]|\$\$(.+?)\$\$/g,
      (match, _, inline, display, index) => {
        const rendered = inline ? '$' + inline + '$' : display ? '\n$$\n' + display + '\n$$\n'
          : match === '\\[' || match === '\\]' ? '\n$$\n' : match
        if (rendered !== match) {
          delta += match.length - rendered.length
          edits.push([base + index + match.length - delta, delta])
        }
        return rendered
      })
  })
  edits.reverse()
  return { value, original: (position: number) => position + (edits.find(([end]) => end <= position)?.[1] ?? 0) }
}

type Root = Extract<NonNullable<Parameters<AllowElement>[2]>, {type:'root'}>
type Element = NonNullable<ExtraProps['node']>

// Anchor source spans before one formula becomes multiple DOM nodes.
function anchors(text: string, original: (position:number) => number, first: boolean) {
  return () => (tree: Root) => {
    const visit = (parent: Root | Element) => {
      for (const [index,node] of parent.children.entries()) {
        if (node.type !== 'element' && node.type !== 'text') continue
        const code = node.type === 'element' && node.tagName === 'pre' ? node.children[0] : node
        const literal = node.type === 'text' ? node :
          code?.type === 'element' && code.tagName === 'code' ? code.children[0] : undefined
        if (!node.position || literal?.type !== 'text') {
          if (node.type === 'element') visit(node)
          continue
        }
        const start = original(node.position.start.offset!)
        const end = original(node.position.end.offset!)
        const raw = text.slice(start, end)
        const visible = node.type === 'text' ? literal.value : literal.value.replace(/\n$/, '')
        const offset = raw.indexOf(visible)
        const from = offset < 0 ? start : start + offset
        const to = offset < 0 ? end : from + visible.length
        const block = node.type === 'element' && node.tagName === 'pre'
        parent.children[index] = { type:'element', tagName:block ? 'div' : 'span',
          properties:{ 'data-source-start':from, 'data-source-end':to }, children:[node] }
      }
    }
    const title = tree.children[0]
    if (first && title?.type === 'element' && /^h[1-6]$/.test(title.tagName) && /^ {0,3}#{1,6}\s/.test(text))
      tree.children.shift()
    visit(tree)
  }
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const { t } = useLanguage()
  const block = useRef<HTMLPreElement>(null)
  const [status, setStatus] = useState<'copy' | 'copied' | 'selected'>('copy')
  async function copy() {
    const source = block.current!
    if (navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(source.innerText.replace(/\n$/, ''))
        setStatus('copied')
        return
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotAllowedError')) throw error
      }
    }
    window.getSelection()!.selectAllChildren(source)
    setStatus('selected')
  }
  return <div className="vf-answer-code">
    <button type="button" onClick={copy} onBlur={() => setStatus('copy')} aria-live="polite">
      <Copy aria-hidden />
      {status === 'copied' ? t('已复制', 'Copied') : status === 'selected' ?
        t('已选中，请手动复制', 'Selected, copy manually') : t('复制代码', 'Copy code')}
    </button>
    <pre ref={block}>{children}</pre>
  </div>
}

const components: Components = {
  h1: ({ children }) => <h2>{children}</h2>,
  pre: CodeBlock,
  table: ({ children }) => <div className="vf-answer-table"><table>{children}</table></div>,
  img: ({ alt }) => <span>{alt}</span>,
  a: ({ href, children }) => href && /^https?:\/\//i.test(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
}

const math: [typeof rehypeKatex, object] = [rehypeKatex, { trust: false, maxSize: 20, maxExpand: 500 }]

export const ReaderMarkdown = memo(function ReaderMarkdown({text, first}: {text:string; first:boolean}) {
  const {value,original} = mathDelimiters(text)
  return <div className="om-markdown vf-answer reader-prose">
    <Markdown components={{...components, pre:'pre'}} remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[anchors(text, original, first), math]}>{value}</Markdown>
  </div>
})

export const QuestionText = memo(function QuestionText({text}:{text:string}) {
  if (!/[`*$~_\\[|]/.test(text)) return text
  return <DiagramBlocks text={text}>{part => <span className="vf-question-text">
    <Markdown components={{...components, p:'span', pre:'span', a:'span', h1:'strong', h2:'strong', h3:'strong'}}
      remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[math]}>{mathDelimiters(part).value}</Markdown>
  </span>}</DiagramBlocks>
})

export const AnswerMarkdown = memo(function AnswerMarkdown({ text, onPrompt }: { text: string; onPrompt?: (draft: string) => void }) {
  return <DiagramBlocks text={text} onPrompt={onPrompt}>{part => <div className="om-markdown vf-answer">
    <Markdown components={components} remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[math]}>
      {mathDelimiters(part).value}
    </Markdown>
  </div>}</DiagramBlocks>
})
