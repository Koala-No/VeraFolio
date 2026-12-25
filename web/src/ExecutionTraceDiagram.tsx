import { Combobox } from './Popover'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, Columns2, Expand, Pause, Play, SquareCode, X } from 'lucide-react'
import { useMutation } from '@tanstack/react-query'
import { request } from './api'
import { server } from './storage'
import { TraceHeap } from './TraceHeap'
import { offlineTrace, type Frame } from './offlineTrace'
import { cTrace, arrayExample, listExample } from './cTrace'
import { micropythonTrace } from './micropythonTrace'
import { hasDesktopPython, useTraceRuntime, setTraceRuntime, type TraceRuntime } from './traceRuntime'
import { desktopTrace, useDesktopPython } from './DesktopPython'
import { useLanguage } from './language'
import './trace.css'

function Playback({ source, frames, at, setStep, focus, locate }: {
  source: string, frames: Frame[], at: number, setStep: (step: number) => void, focus: boolean, locate: (line: number) => void
}) {
  const { t } = useLanguage()
  const controls = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (focus && controls.current) {
      controls.current.focus({ preventScroll: true })
      const pane = controls.current.closest<HTMLElement>('.om-pane-right, .om-trace-dialog')!
      const top = controls.current.getBoundingClientRect().top - pane.getBoundingClientRect().top
      if (top < 0 || top + 320 > pane.clientHeight) pane.scrollTop += top - 16
    }
  }, [focus])
  const [playing, setPlaying] = useState(false)
  const [predict, enable] = useState(false)
  const [pointer, choose] = useState('')
  const [target, setTarget] = useState('')
  const [answer, check] = useState<{ correct: boolean, actual: string }>()
  const frame = frames[at]
  const end = frames.length - 1
  useEffect(() => {
    if (!playing) return
    if (at === end) { setPlaying(false); return }
    const id = window.setTimeout(() => {
      if (controls.current!.getClientRects().length) setStep(at + 1)
      else setPlaying(false)
    }, 700)
    return () => window.clearTimeout(id)
  }, [at, end, playing, setStep])
  const next = frames[at + 1]
  const changes = new Set(Object.keys(frame.pointer_edges).filter(name =>
    frames[at - 1]?.pointer_edges[name] !== frame.pointer_edges[name]))
  const pointers = next ? Object.keys(next.pointer_edges) : []
  const candidates = new Set([...Object.keys(frame.heap_nodes), ...(next ? Object.keys(next.heap_nodes) : []), 'null'])
  function go(step: number) {
    setPlaying(false)
    if (at === step) return
    if (step === end || !step) controls.current!.focus({ preventScroll: true })
    if (predict && pointer && target && step === at + 1) {
      const actual = next.pointer_edges[pointer] ?? 'null'
      check({ correct: actual === target, actual: pointer + ' → ' + actual })
    } else check(undefined)
    const upcoming = frames[step + 1]
    if (!upcoming || !Object.hasOwn(upcoming.pointer_edges, pointer)) choose('')
    setTarget('')
    setStep(step)
  }
  return <section className="om-snapshot" aria-label={t('执行快照', 'Execution snapshot')}>
    {frame.event !== 'output' && <>
    <nav ref={controls} tabIndex={-1} aria-label={t('单步执行', 'Playback')} onKeyDown={e => {
      const step = new Map([['ArrowLeft', at - 1], ['ArrowRight', at + 1], ['Home', 0], ['End', end]]).get(e.key)
      if (step === undefined) return
      e.preventDefault()
      go(Math.max(0, Math.min(step, end)))
    }}>
      <button aria-label={t('回到第一步', 'Reset')} disabled={!at} onClick={() => go(0)}><ChevronFirst aria-hidden /></button>
      <button aria-label={t('上一步', 'Previous step')} disabled={!at} onClick={() => go(at - 1)}><ChevronLeft aria-hidden /></button>
      <button aria-label={playing ? t('暂停', 'Pause') : t('播放', 'Play')} className="primary"
        disabled={!end || (predict && !!pointers.length)} onClick={() => {
          enable(false)
          check(undefined)
          if (at === end) setStep(0)
          setPlaying(!playing)
        }}>{playing ? <Pause aria-hidden /> : <Play aria-hidden />}</button>
      <button aria-label={t('下一步', 'Next step')} disabled={at === end} onClick={() => go(at + 1)}><ChevronRight aria-hidden /></button>
      <button aria-label={t('最后一步', 'Last step')} disabled={at === end} onClick={() => go(end)}><ChevronLast aria-hidden /></button>
      <div className="om-progress-row">
        <span aria-live="polite">{t('步骤', 'Step')} {frame.step}/{frames.length}</span>
        <input type="range" aria-label={t('执行进度', 'Step position')} min={1} max={frames.length}
          value={at + 1} onChange={e => go(Number(e.target.value) - 1)} />
      </div>
    </nav>
    <button className="om-current-line" aria-label={t('定位第 ' + frame.line + ' 行', 'Go to line ' + frame.line)} onClick={() => locate(frame.line)}>
      <code aria-current="step"><span>{frame.line}</span>{source.split('\n')[frame.line - 1]}</code>
    </button>
    </>}
    {answer && <p role="status" className={'om-badge om-badge-' + (answer.correct ? 'ok' : 'err')}>
      {answer.correct ? t('预测正确', 'Correct') : t('预测不符', 'Mismatch')} · {answer.actual}
    </p>}
    {Object.entries(frame.array_slots).map(([name, slots]) => <div key={name} className="om-trace-array">
      <code>{name}</code><div data-stack={name === 'stack'}>{slots.map((value, i) => {
        const addresses = Object.entries(frame.stack_vars).filter(([, ref]) => ref === '&' + name + '[' + i + ']')
        return <div className="om-trace-slot" key={i}>
          {addresses.map(([pointer]) => <small key={pointer}>{pointer} ↓</small>)}
          <span data-change={frames[at - 1]?.array_slots[name]?.[i] !== value}>
            <small>{i}</small>{value}{name === 'stack' && frame.stack_vars.top === String(i) && ' ← top'}
          </span>
        </div>
      })}</div>
    </div>)}
    <div className="om-trace-values">{Object.entries(frame.stack_vars).map(([name, value]) =>
      <code key={name} data-change={frames[at - 1]?.stack_vars[name] !== value}>{name} = {value}</code>)}</div>
    {Object.keys(frame.heap_nodes).length > 0 && <>
      {pointers.length > 0 && <label className="om-forecast">
        <input type="checkbox" checked={predict} onChange={e => {
          setPlaying(false); enable(e.target.checked); choose(''); setTarget(''); check(undefined)
        }} />{t('预测下一步指针', 'Predict next pointer')}
      </label>}
      {predict && pointers.length > 0 && <fieldset className="om-prediction">
        <legend className="om-muted-note">{t('选择指针，再画出或选择目标。', 'Pick a pointer, then draw or select its target.')}</legend>
        <label>{t('预测指针', 'Pointer')}
          <Combobox aria-label={t('预测指针', 'Pointer')} value={pointer} onChange={choose}
            options={[{value:'',label:t('选择指针','Choose pointer')},...pointers.map(key=>({value:key,label:key}))]} />
        </label>
        <label>{t('预测目标', 'Target')}
          <Combobox value={target} onChange={setTarget}
            options={[{value:'',label:t('选择目标','Choose target')}, ...[...candidates].map(id => ({value:id,label:id}))]} />
        </label>
      </fieldset>}
      <TraceHeap key={at} frame={frame} changes={changes} target={target}
        onTarget={predict && pointers.length ? setTarget : undefined} />
    </>}
    <div className="om-trace-values">{Object.entries(frame.pointer_edges).map(([name, value]) =>
      <code key={name} data-change={changes.has(name)}>{name} → {value ?? 'null'}</code>)}</div>
    {(frame.stdout || frame.event === 'output') && <div className="om-stdout">
      <span>{t('标准输出', 'Standard output')}</span>
      <pre aria-label={t('标准输出', 'Standard output')} aria-live="polite">{frame.stdout || t('运行完成，没有输出。', 'Finished without output.')}</pre>
    </div>}
  </section>
}

export function ExecutionTraceDiagram({ space }: { space: string }) {
  const { t } = useLanguage()
  const [started, setStarted] = useState(false)
  return <details className="om-trace" onToggle={event => {
    if (event.currentTarget.open) setStarted(true)
  }}>
    <summary><SquareCode aria-hidden />{t('代码执行轨迹图', 'Execution trace')}<ChevronDown aria-hidden /></summary>
    {started && <TraceEditor space={space} />}
  </details>
}

type Draft = { source: string, values: string }
type Example = 'array' | 'list'

function TraceEditor({ space }: { space: string }) {
  const { t } = useLanguage()
  const language = useTraceRuntime()
  const [wide, setWide] = useState(false)
  const [review, setReview] = useState(false)
  const [at, setStep] = useState(0)
  const [sample, setSample] = useState<Example>('array')
  const [drafts, setDrafts] = useState<Partial<Record<TraceRuntime | Example, Draft>>>({})
  const dialog = useRef<HTMLDialogElement>(null)
  const expand = useRef<HTMLButtonElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const numbers = useRef<HTMLPreElement>(null)
  const live = language === 'local-c'
  const remote = language === 'python' || language === 'c' || language === 'cpp'
  const key = live ? sample : language
  const { source, values } = drafts[key] ?? {
    source: live ? (sample === 'array' ? arrayExample : listExample) : '', values: '',
  }
  const run = useMutation({
    gcTime: 0, networkMode: 'always',
    mutationFn: async () => {
      const text = values.trim()
      if (text && !/^-?\d+(?:(?:\s+|\s*,\s*)-?\d+)*$/.test(text))
        throw new Error(t('请用空格或逗号分隔整数。', 'Separate integers with spaces or commas.'))
      const input = text ? text.split(/[\s,]+/).map(Number) : []
      if (input.length > 64 || input.some(n => n < -2147483648 || n > 2147483647))
        throw new Error(t('最多输入 64 个 32 位整数。', 'Supply at most 64 signed 32-bit integers.'))
      if (language === 'local-c') return cTrace(source, input, t)
      if (language === 'local-python') return offlineTrace(source, input, t)
      if (language === 'micropython') return micropythonTrace(source, input, t)
      if (language === 'cpython') return desktopTrace(source, input, t)
      return request<Frame[]>('/' + space + '/trace', 'POST', { language, source, inputs: input })
    },
    onSuccess: frames => setStep(live || frames.at(-1)!.stdout ? frames.length - 1 : 0),
  })
  const { mutate, reset } = run
  const python = useDesktopPython(language === 'cpython', reset)
  useLayoutEffect(() => {
    setReview(false)
    reset()
    if (!live || !source.trim()) return
    const timer = window.setTimeout(() => mutate(), 220)
    return () => window.clearTimeout(timer)
  }, [key, live, source, values, mutate, reset])
  useLayoutEffect(() => { if (wide) dialog.current!.showModal() }, [wide])
  const lines = source.split('\n')
  const errorLine = Number(run.error?.message.match(/(?:第 |[Ll]ine )(\d+)/)?.[1])
  const active = errorLine || run.data?.[at].line
  useLayoutEffect(() => {
    const area = editor.current!
    if (!active || document.activeElement === area) return
    const height = parseFloat(getComputedStyle(area).lineHeight)
    const y = (active - 1) * height
    if (y < area.scrollTop || y + height + 16 > area.scrollTop + area.clientHeight)
      area.scrollTop = y - area.clientHeight / 2
  }, [active, wide])
  function locate(line: number) {
    const area = editor.current!
    const start = lines.slice(0, line - 1).reduce((count, text) => count + text.length + 1, 0)
    area.focus({ preventScroll: true })
    area.setSelectionRange(start, start + lines[line - 1].length)
    area.scrollTop = (line - 1) * parseFloat(getComputedStyle(area).lineHeight) - area.clientHeight / 2
    area.scrollIntoView({ block: 'nearest' })
  }
  const title = t('代码执行轨迹图', 'Execution trace')
  const workspace = <div className="om-trace-workspace">
    <fieldset className="om-trace-editor" disabled={run.isPending && !live}>
      <label className="om-runtime">{t('执行环境', 'Runtime')}
        <Combobox value={language} onChange={setTraceRuntime} options={[
          {value:'local-python', label:t('内置 · Python 逐步模拟','Built-in · Python simulator')},
          {value:'micropython', label:t('内置 · MicroPython','Built-in · MicroPython')},
          ...hasDesktopPython() ? [{value:'cpython', label:t('本机 · CPython 教学轨迹','Local · CPython teaching trace')}] : [],
          {value:'local-c', label:t('本机 · C/C++ 逐步模拟','Local · C/C++ simulator')},
          ...server ? ['Python','C','C++'].map((label,i) => ({value:['python','c','cpp'][i], label:'Docker · '+label})) : [],
        ]} />
      </label>
      {python.controls}
      {live && <div className="om-trace-actions" role="group" aria-label={t('示例程序', 'Examples')}>
        <button aria-pressed={sample === 'array'} onClick={() => setSample('array')}>{t('数组反转', 'Reverse array')}</button>
        <button aria-pressed={sample === 'list'} onClick={() => setSample('list')}>{t('链表反转', 'Reverse list')}</button>
      </div>}
      <p className="om-muted-note">{live
        ? t('编辑即更新，默认显示最后一步。支持 int、数组、循环、指针和 Node 链表，最多 128 步。', 'Edits preview the last step. Supports int, arrays, loops, pointers and Node lists. Up to 128 steps.')
        : language === 'local-python'
          ? t('每行赋值或 print，最多 128 步。用 input[0] 读取整数，用 Node 创建节点。运行循环可选内置 MicroPython。', 'Assignments and print, up to 128 steps. Read input[0] or create a Node. Choose MicroPython for loops.')
          : language === 'cpython'
            ? t('逐行显示整数、列表、条件与循环。用 int(input()) 读整数。最多 128 步，不支持导入模块。', 'Trace integers, lists, branches and loops. Use int(input()) for integers. Up to 128 steps. Imports are unavailable.')
          : language === 'micropython'
            ? t('内置离线解释器，无需安装。可用函数和循环，input() 每次读取一个整数。只显示输出，限时 3 秒。', 'Built in and offline. Use functions, loops and input() for one integer at a time. Output only, 3-second limit.')
            : t('仅在确认后发送代码和整数到 ', 'Only after confirmation, send source and integers to ') + server}
      </p>
      <label>{t('源代码', 'Source code')}
        <span className="om-trace-code">
          <span aria-hidden className="om-line-numbers"><pre key={key} ref={numbers}>{lines.map((_, i) => i + 1).join('\n')}</pre></span>
          <textarea key={key} ref={editor} wrap="off" spellCheck={false} value={source} rows={wide ? 14 : 6} maxLength={8192}
            aria-label={t('源代码', 'Source code')}
            style={active ? { backgroundPositionY: 'calc(8px + ' + ((active - 1) * 1.625) + 'em)' } : { backgroundImage: 'none' }}
            onScroll={e => { numbers.current!.style.transform = 'translateY(-' + e.currentTarget.scrollTop + 'px)' }}
            onChange={e => setDrafts({ ...drafts, [key]: { source: e.target.value, values } })} />
        </span>
      </label>
      <div className="om-trace-run">
        <label>{t('整数输入', 'Integer input')}
          <input value={values} maxLength={800} placeholder={t('例  3 5 8', 'e.g. 3 5 8')}
            onChange={e => setDrafts({ ...drafts, [key]: { values: e.target.value, source } })} />
        </label>
        {!live && !review && <button className="primary" disabled={!source.trim() || python.blocked} onClick={() => remote ? setReview(true) : mutate()}>
          <Play aria-hidden />{run.isPending ? t('正在运行…', 'Running…')
            : remote ? t('发送到服务器运行', 'Send and run on hub') : t('运行代码', 'Run code')}
        </button>}
      </div>
      {review && <div className="om-verify-send">
        <p>{t('将发送上方代码及整数到 ', 'Send the source and integers above to ')}{server}</p>
        <div className="om-trace-actions">
          <button onClick={() => setReview(false)}>{t('取消', 'Cancel')}</button>
          <button className="primary" onClick={() => { setReview(false); mutate() }}>{t('确认发送并运行', 'Confirm and run')}</button>
        </div>
      </div>}
    </fieldset>
    <div className="om-trace-view">
      {wide && <h3>{t('执行快照', 'Execution snapshot')}</h3>}
      {run.isError && <div role="alert"><p>{run.error.message}</p>
        {errorLine > 0 && errorLine <= lines.length && <button onClick={() => locate(errorLine)}>
          {t('定位第 ' + errorLine + ' 行', 'Go to line ' + errorLine)}
        </button>}
      </div>}
      {run.data && <Playback key={run.submittedAt} frames={run.data} source={source}
        at={at} setStep={setStep} focus={!live} locate={locate} />}
      {wide && !run.data && !run.isError && <p className="om-muted-note">{live
        ? t('输入代码查看变化。', 'Enter code to preview changes.')
        : t('运行代码后在这里查看结果。', 'Run the program to see its output here.')}</p>}
    </div>
  </div>
  return <>
    <div className="om-trace-actions">
      {!live && <button disabled={run.isPending} onClick={() => { setTraceRuntime('local-c'); setWide(true) }}>
        <Columns2 aria-hidden />{t('C/C++ 可视化', 'Visualize C/C++')}
      </button>}
      <button ref={expand} onClick={() => setWide(true)}><Expand aria-hidden />{t('展开编辑器', 'Expand editor')}</button>
    </div>
    {wide ? <dialog ref={dialog} className="om-trace-dialog" aria-label={title}
      onClose={() => { setWide(false); expand.current!.focus({ preventScroll: true }) }}
      onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation() }}>
      <header>{title}
        <button aria-label={t('收起编辑器', 'Collapse editor')} onClick={() => dialog.current!.close()}><X aria-hidden /></button>
      </header>
      {workspace}
    </dialog> : workspace}
  </>
}
