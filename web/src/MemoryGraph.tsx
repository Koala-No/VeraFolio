import { Combobox } from './Popover'
import { useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Network } from 'lucide-react'
import { useLanguage } from './language'
import type { LearnerMemory } from './memory'
import { ZoomView } from './ZoomView'

type Layer = 'L1' | 'L2' | 'L3'
type Point = { id: string; layer: Layer; caption: string; x: number; y: number }

type GraphPage = { attempts: number[]; sessions: { index: number; start: number; ids: string[] }[] }
// Leave a gap between 54-unit touch targets on the 130- and 70-unit rings.
const outerLimit = 14
const innerLimit = 7

function graphPages({ facts, traces }: LearnerMemory) {
  const pages: GraphPage[] = [{ attempts: [], sessions: [] }]
  function roomFor(count: number) {
    const page = pages.at(-1)!
    if (page.attempts.length + count <= outerLimit && page.sessions.length < innerLimit) return page
    pages.push({ attempts: [], sessions: [] })
    return pages.at(-1)!
  }
  const remaining = new Map(traces.map((a,i) => [a.id,i]))
  facts.forEach((f,index) => {
    for (let start = 0; start < f.attempts.length; start += outerLimit) {
      const ids = f.attempts.slice(start,start + outerLimit)
      const page = roomFor(ids.length)
      page.sessions.push({index,start,ids})
      for (const id of ids) {
        page.attempts.push(remaining.get(id)!)
        remaining.delete(id)
      }
    }
  })
  // Excluding part of a quiz hides the session but keeps its other attempts.
  for (const index of remaining.values()) roomFor(1).attempts.push(index)
  return pages
}

export function MemoryGraph({ data, sessions }: {
  data: LearnerMemory; sessions: Record<LearnerMemory['facts'][number]['surface'], string>
}) {
  const { t } = useLanguage()
  const [hidden, setHidden] = useState<Layer[]>([])
  const [focus, setFocus] = useState<string>()
  const [hover, setHover] = useState<string>()
  const group = useRef<SVGGElement>(null)
  const [page, setPage] = useState(0)
  const pages = useMemo(() => graphPages(data), [data])
  const current = Math.min(page, pages.length - 1)
  const {attempts, sessions: groups} = pages[current]
  const labels = { L1: t('作答','Attempts'), L2: t('学习','Sessions'), L3: t('档案','Profile') }
  const { profile, traces, facts } = data
  const nodes = new Map<string, Point>()
  function add(layer: Layer, id: string, caption: string, radius: number, turn: number) {
    if (hidden.includes(layer)) return
    const angle = 2 * Math.PI * turn
    nodes.set(id, { id, layer, caption, x: radius * Math.sin(angle), y: -radius * Math.cos(angle) })
  }
  const excerpt = Array.from(profile.markdown).slice(0,48).join('')
  add('L3', profile.id, excerpt.length < profile.markdown.length ? excerpt + '…' : excerpt || t('尚未填写档案', 'No profile yet'), 0, 0)
  attempts.forEach((index,i) => {
    const a = traces[index]
    const prefix = t(`作答 ${index+1} · `,`Attempt ${index+1} · `)
    add('L1', a.id, prefix + a.topic + ' · ' + (a.choice ?? t('未选','No choice')) + (a.confidence === 'uncertain' ? '?' : ''), 130, i / attempts.length)
  })
  const edges: [Point, Point][] = []
  groups.forEach(({index,start,ids},i) => {
    const f = facts[index]
    const title = t(`第 ${index+1} 次学习`, `Session ${index+1}`) + ' · ' + sessions[f.surface]
    const count = f.attempts.length
    const range = ids.length === count ? count : `${start+1}–${start+ids.length} / ${count}`
    add('L2', f.id, title + ' · ' + range, 70, (i + .25) / groups.length)
    const fact = nodes.get(f.id)
    if (!fact) return
    for (const id of [profile.id, ...ids]) {
      const point = nodes.get(id)
      if (point) edges.push([fact, point])
    }
  })
  const points = Array.from(nodes.values())
  const activeId = hover ?? focus
  const selected = activeId && nodes.get(activeId)
  const near = new Set([activeId])
  for (const [a,b] of edges) {
    if (a === selected) near.add(b.id)
    if (b === selected) near.add(a.id)
  }
  function move(step: number) {
    const index = points.findIndex(p => p.id === activeId)
    const next = index < 0 ? (step > 0 ? 0 : points.length-1) : (index + step + points.length) % points.length
    const target = group.current!.children[next] as SVGGElement
    setHover(undefined)
    target.focus()
  }
  function changePage(index: number) {
    if (index < 0 || index >= pages.length) return
    setHover(undefined)
    setFocus(undefined)
    setPage(index)
  }
  return <details className="memory-graph" onToggle={event => {
    if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' })
  }}>
    <summary><Network aria-hidden/>{t('记忆图谱','Memory graph')}<ChevronRight aria-hidden/></summary>
    <div className="memory-view">
      <div className="memory-layers">
        {(['L3','L2','L1'] as const).map(layer => <label key={layer} data-layer={layer}>
          <input type="checkbox" checked={!hidden.includes(layer)}
            onChange={e => {
              setHover(undefined)
              setHidden(e.target.checked ? hidden.filter(item => item !== layer) : [...hidden, layer])
            }} />
          <span>{layer} {labels[layer]}</span>
        </label>)}
      </div>
      <div className="memory-caption">
        {points.length > 1 && <button type="button" aria-label={t('上一个节点','Previous node')} onClick={() => move(-1)}><ChevronLeft aria-hidden/></button>}
        <p aria-live="polite" className="om-muted-note">{selected ? selected.layer + ' · ' + selected.caption :
          points.length ? t('选择节点，查看两步内的关联。','Select a node to see links up to two steps away.') :
            t('勾选图层即可显示记录。','Select a layer to show its records.')}</p>
        {points.length > 1 && <button type="button" aria-label={t('下一个节点','Next node')} onClick={() => move(1)}><ChevronRight aria-hidden/></button>}
      </div>
      {pages.length > 1 && <div className="memory-pages" role="group" aria-label={t('记忆图谱分页','Memory graph pages')}>
        <button type="button" aria-label={t('上一页','Previous page')} aria-disabled={current === 0}
          onClick={() => changePage(current-1)}><ChevronLeft aria-hidden /></button>
        <Combobox aria-label={t('图谱页码','Graph page')} value={String(current)} onChange={v=>changePage(Number(v))}
          options={pages.map((_,i)=>({value:String(i),label:(i+1)+' / '+pages.length}))} />
        <span className="sr-only" role="status">{t(`第 ${current+1} / ${pages.length} 页`,`Page ${current+1} of ${pages.length}`)}</span>
        <button type="button" aria-label={t('下一页','Next page')} aria-disabled={current === pages.length - 1}
          onClick={() => changePage(current+1)}><ChevronRight aria-hidden /></button>
      </div>}
      <ZoomView>
        <svg viewBox="-160 -160 320 320" role="group" aria-label={t('记忆关联图','Memory connections')}>
          {([['L1',130],['L2',70]] as const).map(([layer,r]) => !hidden.includes(layer) &&
            <circle key={layer} data-layer={layer} r={r} stroke="currentColor" strokeWidth="40" opacity=".055" fill="none" />)}
          {edges.map(([a,b]) => {
            const active = near.has(a.id) || near.has(b.id)
            return <line key={a.id+b.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={active ? 'var(--accent)' : 'var(--border-strong)'} strokeWidth={active ? 3 : 1.5} />
          })}
          <g ref={group} onKeyDown={event => {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
            event.preventDefault()
            move(event.key === 'ArrowRight' ? 1 : -1)
          }}>
            {points.map(({ x,y,layer,id,caption }) =>
              <g key={id} transform={`translate(${x} ${y})`} role="img" tabIndex={0} data-layer={layer}
                aria-label={layer + ' · ' + caption} onPointerEnter={e => { if (e.pointerType === 'mouse') setHover(id) }}
                onPointerLeave={() => setHover(undefined)} onClick={e => e.currentTarget.focus()}
                onFocus={() => { setHover(undefined); setFocus(id) }}>
                <circle r="27" fill="transparent" />
                <circle r={layer === 'L3' ? 23 : layer === 'L2' ? 17 : 14} fill="var(--bg-surface)" stroke="currentColor" strokeWidth={activeId === id ? 4 : 1.5} />
                <text textAnchor="middle" y="5" fill="currentColor" fontSize="14" fontWeight="600">{layer}</text>
              </g>)}
          </g>
        </svg>
      </ZoomView>
    </div>
  </details>
}
