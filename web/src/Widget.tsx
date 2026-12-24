import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { widgetBlocks } from './markdown'
import { useLanguage } from './language'
import { parseWidget, WidgetError } from './widgets'
import charts from '../node_modules/chart.js/dist/chart.umd.min.js?raw'
import mermaid from 'mermaid/dist/mermaid.min.js?raw'
import runtime from './widgetFrame.js?raw'
import palette from './palette.css?raw'
import controls from './widgetFrame.css?raw'

const titles = { html: 'Interactive HTML', svg: 'SVG', mermaid: 'Mermaid', chart: 'Chart.js', geogebra: 'GeoGebra' }

function appearance() {
  const { dataset, lang } = document.documentElement
  return { theme: dataset.theme, lang }
}

function frameDocument(kind: string, source: string) {
  let widget
  try {
    widget = parseWidget(kind, source)
  } catch (error) {
    if (error instanceof WidgetError) return null
    throw error
  }
  // srcdoc inherits the native window's CSP. Tauri replaces the nonce token at launch.
  const token = document.getElementById('widget-nonce')!.nonce!
  const nonce = token.startsWith('__') ? crypto.randomUUID() : token
  const library = kind === 'chart' ? charts : kind === 'mermaid' ? mermaid : ''
  const data = JSON.stringify({ widget, hostOrigin: window.origin, initial: appearance() }).replaceAll('<', '\\u003c')
  const html = `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>${palette}\n${controls}</style></head><body><form></form>
    <script nonce="${nonce}">${library}</script>
    <script nonce="${nonce}">const { widget, hostOrigin, initial }=${data};\n${runtime}</script></body></html>`
  return { title: titles[widget.kind], html }
}

export function DiagramBlocks({ text, onPrompt, children }: {
  text: string; onPrompt?: (text: string) => void
  children: (part: string, start: number) => ReactNode
}) {
  const { t } = useLanguage()
  return widgetBlocks(text).map(({text: part, kind, start}, i) => {
    if (!kind) return part.trim() && <Fragment key={i}>{children(part, start)}</Fragment>
    if (i > 16) return <details key={i} className="vf-diagram-source">
      <summary>{t('图示超过 8 个，查看源码', 'Diagram limit reached. View source')}</summary>
      <pre>{part}</pre>
    </details>
    return <Widget key={i} kind={kind} source={part} onPrompt={onPrompt}/>
  })
}

function Widget({ kind, source, onPrompt }: {
  kind: string; source: string; onPrompt?: (text: string) => void
}) {
  const { t } = useLanguage()
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(100)
  const doc = useMemo(() => frameDocument(kind, source), [kind, source])
  const [failed, setFailed] = useState<typeof doc>()
  function updateAppearance() {
    frame.current!.contentWindow?.postMessage({ version: 1, type: 'appearance', ...appearance() }, '*')
  }
  useLayoutEffect(() => {
    if (!doc || failed === doc) return
    function receive(event: MessageEvent) {
      const source = frame.current!.contentWindow
      if (!source || event.source !== source || event.origin !== 'null') return
      const data = event.data
      if (data?.version !== 1) return
      if (data.type === 'error') setFailed(doc)
      if (data.type === 'resize' && Number.isInteger(data.height) && data.height > 0 && data.height <= 24000)
        setHeight(data.height)
      if (kind === 'html' && data.type === 'prompt' && typeof data.text === 'string' &&
          data.text.trim() && data.text.length <= 500) onPrompt?.(data.text)
    }
    const observer = new MutationObserver(updateAppearance)
    observer.observe(document.documentElement, { attributeFilter: ['data-theme', 'lang'] })
    window.addEventListener('message', receive)
    return () => {
      observer.disconnect()
      window.removeEventListener('message', receive)
    }
  }, [doc, kind, onPrompt, failed])
  if (!doc || failed === doc) return <div className="vf-diagram-source">
    <p role="alert">{t('无法显示图示。请检查图示类型、数据和控件标签。', 'Cannot display diagram. Check the format, data and control labels.')}</p>
    <details><summary>{t('查看图示源码', 'View diagram source')}</summary><pre>{source}</pre></details>
  </div>
  return <iframe ref={frame} sandbox="allow-scripts" title={doc.title} aria-label={doc.title}
    className="block w-full border-0 rounded-[var(--radius-card)] my-3 first:mt-0 last:mb-0"
    onLoad={updateAppearance} height={height} srcDoc={doc.html} />
}
