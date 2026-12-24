import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { CaseSensitive, RotateCcw } from 'lucide-react'
import { useLanguage } from './language'
import './reader.css'

const key = 'verafolio.reader'
type Display = { size: number | null; width: number | null; font: 'serif' | 'sans'; paper: 'auto' | 'cream' | 'white' | 'mint' }
const defaults: Display = { size: null, width: null, font: 'serif', paper: 'auto' }

function readDisplay(raw: string | null): Display {
  if (raw === null) return defaults
  const { size, width, font, paper } = JSON.parse(raw)
  if ((size !== null && !(Number.isInteger(size) && size >= 14 && size <= 24)) ||
    (width !== null && !(Number.isInteger(width) && width >= 48 && width <= 104)) ||
    !['serif','sans'].includes(font) || !['auto','cream','white','mint'].includes(paper))
    throw new Error('Invalid reading preferences')
  return { size, width, font, paper }
}

function subscribe(notify: () => void) {
  window.addEventListener(key, notify)
  return () => window.removeEventListener(key, notify)
}

function useDisplay() {
  return readDisplay(useSyncExternalStore(subscribe, () => localStorage.getItem(key)))
}

export function ReaderPage({ children }: { children: ReactNode }) {
  const value = useDisplay()
  return <div className="om-focus-inner" data-paper={value.paper} data-type={value.font} style={{
    '--reader-size': value.size && value.size + 'px',
    '--measure': value.width && value.width + 'ch',
  } as CSSProperties}>{children}</div>
}

export function ReaderDisplayControls() {
  const [open, setOpen] = useState(false)
  const [autoSize, setAutoSize] = useState(17)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const { t } = useLanguage()
  const name = t('阅读设置', 'Reading settings')
  useLayoutEffect(() => {
    if (!open) return
    const el = panel.current!
    const resize = new ResizeObserver(() => setAutoSize(parseFloat(getComputedStyle(el).getPropertyValue('--reader-auto-size'))))
    resize.observe(el.closest('.om-pane-center')!)
    return () => resize.disconnect()
  }, [open])
  return <>
    <button type="button" className="reader-toggle" aria-label={name} title={name}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}><CaseSensitive aria-hidden /></button>
    {open && <ReaderSettings ref={panel} id={id} autoSize={autoSize} />}
  </>
}

export function ReaderSettings({id, ref, autoSize}: {id?: string; ref?: React.Ref<HTMLDivElement>; autoSize?: number}) {
  const { t } = useLanguage()
  const value = useDisplay()
  function change(patch: Partial<Display>) {
    localStorage.setItem(key, JSON.stringify({ ...value, ...patch }))
    window.dispatchEvent(new Event(key))
  }
  const pixels = value.size ?? autoSize
  const size = pixels ? pixels + 'px' : t('自动','Auto')
  const width = value.width ? value.width + 'ch' : t('自动','Auto')
  return <div className="reader-settings" ref={ref} id={id} role="group" aria-label={t('阅读设置','Reading settings')}>
      <label>{t('字号', 'Text size')} · {size}
        <input type="range" min="14" max="24" aria-valuetext={size} value={pixels ?? 17} onChange={e => change({ size: e.target.valueAsNumber })} />
      </label>
      <label>{t('行宽', 'Line width')} · {width}
        <input type="range" min="48" max="104" aria-valuetext={width} value={value.width ?? 76} onChange={e => change({ width: e.target.valueAsNumber })} />
      </label>
      <label>{t('正文字体','Typeface')}
        <select value={value.font} onChange={e => change({ font: e.target.value as Display['font'] })}>
          <option value="serif">{t('衬线体','Serif')}</option>
          <option value="sans">{t('无衬线体','Sans serif')}</option>
        </select>
      </label>
      <label>{t('纸张颜色','Paper')}
        <select value={value.paper} onChange={e => change({ paper: e.target.value as Display['paper'] })}>
          <option value="auto">{t('跟随主题','Theme')}</option>
          <option value="white">{t('白纸','White')}</option>
          <option value="cream">{t('米黄','Cream')}</option>
          <option value="mint">{t('浅绿','Mint')}</option>
        </select>
      </label>
      <button type="button" onClick={() => change(defaults)}><RotateCcw aria-hidden />{t('重置阅读设置','Reset reading settings')}</button>
  </div>
}
