import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type LucideIcon, ChevronDown, Eraser, Hand, Highlighter, NotebookPen, PenLine, PenTool, Pointer, Redo2, Trash2, Undo2 } from 'lucide-react'
import { useContext, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { request, type Citation } from './api'
import { useLanguage } from './language'
import { Privacy } from './Privacy'
import { server } from './storage'
import type { InkTarget, Point, Stroke } from './syncEngine'
import './ink.css'

type Mark = Omit<Stroke, keyof InkTarget>
type Target = InkTarget | {question_id:string}
type Tool = Mark['tool'] | 'eraser' | 'pan'
type Change = {add:Mark[]; remove:Mark[]}
type Gesture = {pointer:number; mark:Mark; removed:Set<string>}
type Preview = {provider:string; model:string; images:string[]; text:string; token:string}
type Aid = { pending:boolean; confirm:(send:()=>void)=>void }

function Diagnosis({canvas, question, disabled, aid}: {
  canvas:React.RefObject<HTMLCanvasElement | null>; question:string; disabled:boolean; aid?:Aid
}) {
  const {space,tutorAvailable} = useContext(Privacy)!
  const {t,output} = useLanguage()
  const review = useMutation({
    networkMode:'always', gcTime:0,
    mutationFn:(prior?:Preview) => {
      const target = {question_id:question}
      const path = '/' + space + '/ink/'
      if (prior) return request<string | Preview>(path+'diagnose','POST',{
        target, output_language:output, image:prior.images[0], approval:{token:prior.token,confirm:true},
      })
      const source = canvas.current!
      const snapshot = document.createElement('canvas')
      snapshot.width = source.width
      snapshot.height = source.height
      const ctx = snapshot.getContext('2d')!
      ctx.fillStyle = 'white'
      ctx.fillRect(0,0,source.width,source.height)
      ctx.drawImage(source,0,0)
      return request<string | Preview>(path+'preview','POST',{
        target, output_language:output, image:snapshot.toDataURL('image/png'),
      })
    },
  })
  const preview = typeof review.data === 'object' ? review.data : null
  return <div className="ink-diagnosis">
    {tutorAvailable ? <button type="button" disabled={disabled || review.isPending || !!preview}
      onClick={()=>review.mutate(undefined)}>{t('诊断手写步骤','Check handwritten steps')}</button>
    : !disabled && <p className="om-muted-note">{server
      ? t('诊断手写步骤需在服务器配置支持图片的模型。', 'To check your work, set up a model that accepts images on the server.')
      : t('如需诊断手写步骤，请在「模型与检索」中选择支持图片的主模型。', 'To check your work, choose a main model that accepts images in Models and retrieval.')}</p>}
    {review.isPending && <p role="status">{t('处理中…','Working…')}</p>}
    {review.error && <p role="alert">{t('请核对模型设置并重新预览。','Check model settings and preview again.')}</p>}
    {preview && <section aria-label={t('草稿外发预览','Scratchpad sharing preview')}>
      <p>{t('仅发送下列文字和图片，授权一次。','Send the following text and image once.')}</p>
      <p>{preview.provider} · {preview.model}</p>
      <pre>{preview.text}</pre>
      <img src={preview.images[0]} alt={t('演算草稿快照','Scratchpad snapshot')}/>
      {aid && <strong>{t('确认发送后，本题转为辅助练习，答对也不计独立通过。',
        'Sending counts as help on this question. A correct answer will not count as an independent pass.')}</strong>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="primary" disabled={aid?.pending} onClick={()=>{
          const send = () => review.mutate(preview)
          if (aid) aid.confirm(send)
          else send()
        }}>{t('确认发送草稿','Send scratchpad')}</button>
        <button type="button" disabled={aid?.pending} onClick={review.reset}>{t('取消','Cancel')}</button>
      </div>
    </section>}
    {typeof review.data === 'string' && <p className="whitespace-pre-wrap" role="status">{review.data}</p>}
  </div>
}

function paint(canvas:HTMLCanvasElement, items:Mark[], append = false) {
  const ctx = canvas.getContext('2d')!
  const {width,height} = canvas
  const scale = width / canvas.getBoundingClientRect().width
  if (!append) ctx.clearRect(0,0,width,height)
  ctx.lineCap = ctx.lineJoin = 'round'
  for (const mark of items) {
    ctx.strokeStyle = mark.color
    ctx.globalAlpha = mark.tool === 'highlighter' ? 0.36 : 1
    const [x,y] = mark.points[0]
    ctx.beginPath()
    ctx.moveTo(x*width,y*height)
    for (const [u,v,pressure] of mark.points) {
      ctx.lineWidth = mark.width * scale * (0.25 + pressure)
      ctx.lineTo(u*width,v*height)
      if (mark.tool === 'pen') {
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(u*width,v*height)
      }
    }
    ctx.stroke()
  }
}

function touches(mark:Mark,[u,v]:Point,{width,height}:DOMRect) {
  return mark.points.some(([x,y],i) => {
    const [a,b] = mark.points[Math.max(i-1,0)]
    const dx = (x-a)*width, dy = (y-b)*height
    const px = (u-a)*width, py = (v-b)*height
    const len = dx*dx + dy*dy
    const t = len ? Math.max(0,Math.min(1,(dx*px + dy*py)/len)) : 0
    return Math.hypot(px-t*dx,py-t*dy) <= 6 + mark.width/2
  })
}

function Surface({target,heading,children,aid}: {target:Target;heading?:ReactNode;children?:ReactNode;aid?:Aid}) {
  const {space} = useContext(Privacy)!
  const {t,output} = useLanguage()
  const scratch = target.question_id !== null
  const path = '/' + space + '/ink/'
  const key = ['ink',space,target]
  const client = useQueryClient()
  const toolsId = useId()
  const [expanded,setExpanded] = useState(scratch)
  const [tool,setTool] = useState<Tool>(scratch ? 'pen' : 'pan')
  const [touch,setTouch] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const past = useRef<Change[]>([])
  const future = useRef<Change[]>([])
  const unsaved = useRef<Change[]>([])
  const ink = useQuery({
    queryKey:key, queryFn:() => request<Mark[]>(path+'read','POST',{target}),
    staleTime:Infinity, gcTime:0, networkMode:'always', retry:false,
  })
  const save = useMutation({
    mutationFn:async () => {
      while (unsaved.current.length) {
        const {add,remove} = unsaved.current[0]
        await request<void>(path+'edit','POST',{target,add,remove:remove.map(m=>m.id)})
        unsaved.current.shift()
      }
    },
    scope:{id:JSON.stringify(key)}, networkMode:'always', gcTime:0,
  })
  useLayoutEffect(() => {
    const node = canvas.current!
    const resize = new ResizeObserver(() => {
      const {width,height} = node.getBoundingClientRect()
      if (!width || !height) return
      const scale = Math.min(2,8192/height)
      node.width = Math.round(width*scale)
      node.height = Math.round(height*scale)
      if (ink.data) paint(node,ink.data)
    })
    resize.observe(node)
    return () => resize.disconnect()
  },[ink.data])

  function apply(change:Change) {
    const removed = new Set(change.remove.map(m=>m.id))
    const items = client.getQueryData<Mark[]>(key)!.filter(m=>!removed.has(m.id)).concat(change.add)
    client.setQueryData(key,items)
    paint(canvas.current!,items)
    unsaved.current.push(change)
    save.mutate()
  }
  function commit(change:Change) {
    past.current.push(change)
    future.current = []
    apply(change)
  }

  const writing = expanded && tool !== 'pan'
  function endStroke() {
    const current = gesture.current
    if (!current) return
    gesture.current = null
    const node = canvas.current!
    if (node.hasPointerCapture(current.pointer)) node.releasePointerCapture(current.pointer)
    paint(node,ink.data!)
  }
  function choose(mode: Tool) {
    endStroke()
    setTool(mode)
    if (mode === 'pan') setTouch(false)
  }
  function point(e:PointerEvent<HTMLCanvasElement>) {
    const current = gesture.current
    if (e.pointerId !== current?.pointer) return
    const rect = e.currentTarget.getBoundingClientRect()
    const clamp = (x:number) => Math.max(0,Math.min(1,x))
    const p: Point = [clamp((e.clientX-rect.x)/rect.width),clamp((e.clientY-rect.y)/rect.height),
      e.pointerType === 'pen' ? e.type === 'pointerup' ? current.mark.points.at(-1)![2] : e.pressure : 0.5]
    if (tool === 'eraser') {
      for (const m of ink.data!) if (touches(m,p,rect)) current.removed.add(m.id)
      paint(e.currentTarget,ink.data!.filter(m=>!current.removed.has(m.id)))
    } else {
      current.mark.points.push(p)
      if (tool === 'pen') paint(e.currentTarget,[{...current.mark,points:current.mark.points.slice(-2)}],true)
      else paint(e.currentTarget,[...ink.data!,current.mark])
    }
  }
  function start(e:PointerEvent<HTMLCanvasElement>) {
    if (!writing || !ink.data || gesture.current || (e.pointerType === 'touch' && !touch) || e.button !== 0) return
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId)
    const style = tool === 'highlighter' ? {tool, color:'#eab308',width:17} as const
      : {tool:'pen',color:'#1d4ed8',width:4} as const
    gesture.current = {pointer:e.pointerId, mark:{...style,id:crypto.randomUUID(),points:[]},removed:new Set()}
    point(e)
  }
  function finish(e:PointerEvent<HTMLCanvasElement>) {
    const current = gesture.current
    if (current?.pointer !== e.pointerId) return
    if (e.type === 'pointerup' && tool !== 'eraser') point(e)
    gesture.current = null
    if (e.type !== 'pointerup') return paint(e.currentTarget,ink.data!)
    if (tool === 'eraser') {
      if (current.removed.size) commit({add:[],remove:ink.data!.filter(m=>current.removed.has(m.id))})
    } else commit({add:[current.mark],remove:[]})
  }
  const modes: [Tool,string,LucideIcon][] = [['pan',t('滚动','Scroll'),Hand],['pen',t('钢笔','Pen'),PenTool],
    ['highlighter',t('荧光笔','Highlight'),Highlighter],['eraser',t('橡皮','Eraser'),Eraser]]
  const finger = t('手指书写','Finger drawing')
  const undo = t('撤销','Undo')
  const showActions = !!(ink.data?.length || past.current.length || future.current.length)
  const label = scratch ? t('演算草稿纸','Scratchpad') : t('手写批注','Passage ink')
  const redo = t('重做','Redo')
  const clear = t('清空','Clear')
  const modeStatus = expanded && <div className="ink-mode">
    {writing ? <>
      {modes.find(([mode])=>mode===tool)![1]} · {touch ? t('手指书写已开启','Finger drawing on') : t('仅鼠标和触控笔','Mouse and pen only')}
      <button type="button" onClick={() => choose('pan')}>{t('停止书写','Stop drawing')}</button>
    </> : t('书写已关闭，可滚动。选择画笔开始书写。','Drawing off. Scroll or choose a pen to draw.')}
  </div>
  const saved = <span aria-live="polite" className={expanded && showActions ? 'om-muted-note' : 'sr-only'}>
      {save.isPending ? t('保存中…','Saving…')
        : ink.data && !save.error && t(`已保存 ${ink.data.length} 笔`,`Strokes saved · ${ink.data.length}`)}
    </span>
  const actions = showActions && <>
    <button type="button" aria-label={redo} title={redo} disabled={!future.current.length} onClick={()=>{
      const edit = future.current.pop()!
      past.current.push(edit)
      apply(edit)
    }}><Redo2 aria-hidden/>{scratch && redo}</button>
    <button type="button" aria-label={clear} title={clear} disabled={!ink.data?.length} onClick={()=>commit({add:[],remove:ink.data!})}>
      <Trash2 aria-hidden/>{scratch && clear}
    </button>
  </>
  return <div role="group" aria-label={label} className="ink">
    {!scratch && <div className="om-reading-title">
      {heading}
      <button type="button" aria-label={label} title={label} aria-controls={toolsId} aria-expanded={expanded}
        onClick={() => {
          choose('pan')
          setExpanded(!expanded)
        }}><PenLine aria-hidden/></button>
    </div>}
    <div id={toolsId} className="ink-drawer" inert={!expanded}>
      <div className="ink-tools">
        {modes.map(([mode,name,Icon])=><button type="button" key={mode} disabled={!ink.data}
          aria-label={name} title={name} aria-pressed={tool===mode} onClick={()=>choose(mode)}><Icon aria-hidden/></button>)}
        <button type="button" aria-label={finger} title={finger} aria-pressed={touch} onClick={()=>{
          if (touch) choose('pan')
          else { choose(tool === 'pan' ? 'pen' : tool); setTouch(true) }
        }}>
          <Pointer aria-hidden/>
        </button>
        <button type="button" aria-label={undo} title={undo} disabled={!past.current.length} onClick={()=>{
          const edit = past.current.pop()!
          future.current.push(edit)
          apply({add:edit.remove,remove:edit.add})
        }}><Undo2 aria-hidden/></button>
        {!scratch && actions}
      </div>
    </div>
    <div className="ink-status">{modeStatus}{!scratch && saved}</div>
    {ink.error && <button type="button" onClick={()=>ink.refetch()}>{t('重新加载笔迹','Reload strokes')}</button>}
    {save.error && <button type="button" onClick={()=>save.mutate()}>{t('笔迹未保存，重试','Retry saving strokes')}</button>}
    <div className={scratch ? 'ink-sheet' : 'ink-page'} data-ink={expanded || ink.data?.length !== 0}>
      {children}
      <canvas ref={canvas} aria-label={label} style={{pointerEvents:writing?'auto':'none',touchAction:writing && touch?'none':'auto'}}
        onPointerDown={start} onPointerMove={point} onPointerCancel={finish} onLostPointerCapture={finish} onPointerUp={finish}/>
    </div>
    {scratch && <div className="ink-actions">{saved}{actions}</div>}
    {target.question_id !== null && <Diagnosis key={output+ink.dataUpdatedAt} question={target.question_id}
      canvas={canvas} aid={aid} disabled={!ink.data?.length || save.isPending || save.isError}/>}
  </div>
}

export function InkLayer({citation,heading,children}: {citation?:Citation; heading?:ReactNode; children:ReactNode}) {
  const {space,staleSources} = useContext(Privacy)!
  if (!citation || staleSources) return <>{heading && <div className="om-reading-title">{heading}</div>}{children}</>
  const target = {document_id:citation.document_id ?? space, unit_index:citation.page, question_id:null}
  return <Surface key={JSON.stringify(target)} target={target} heading={heading}>{children}</Surface>
}

export function Scratchpad({question,aid}:{question:{id:string;prompt:string};aid?:Aid}) {
  const {t} = useLanguage()
  const [open,setOpen] = useState(false)
  const {staleSources} = useContext(Privacy)!
  if (staleSources) return null
  return <div>
    <button type="button" className="ink-toggle" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <NotebookPen aria-hidden/>{t('演算草稿纸','Scratchpad')}<ChevronDown aria-hidden/>
    </button>
    {open && <Surface key={question.id} target={{question_id:question.id}} aid={aid}/>}
  </div>
}
