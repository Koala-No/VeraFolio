import { useId, useState, type PointerEvent } from 'react'
import { useLanguage } from './language'
import type { Frame } from './offlineTrace'

type Point = { x: number, y: number }
type Link = { name: string, from: string, field: string, to: string }

function layout(ids: string[], links: Link[]) {
  const children = links.filter(link => /^(left|right|child)/.test(link.field))
  const levels = new Map<string, number>()
  const points = new Map<string, Point>()
  if (children.length) {
    for (const id of ids)
      if (!children.some(link => link.to === id)) levels.set(id, 0)
    for (const [from, level] of levels)
      for (const link of children)
        if (link.from === from && !levels.has(link.to)) levels.set(link.to, level + 1)
  }
  if (!levels.size && links.some(link => !/^(prev|next)$/.test(link.field))) {
    const r = Math.max(75, 22 * ids.length)
    ids.forEach((id, i) => {
      const angle = i / ids.length * 2 * Math.PI
      points.set(id, { x: 60 + r * (1 + Math.sin(angle)), y: 56 + r * (1 - Math.cos(angle)) })
    })
    return { width: 120 + 2*r, height: 112 + 2*r, points }
  }

  const rows: string[][] = []
  for (const id of ids) (rows[levels.get(id) ?? 0] ??= []).push(id)
  const width = Math.max(260, ...rows.map(row => (row.length === 3 ? 108 : 132) * row.length))
  rows.forEach((row, level) => row.forEach((id, i) => {
    points.set(id, { x: width * (i + 0.5) / row.length, y: 58 + level * 112 })
  }))
  return { width, height: 116 + 112 * (rows.length - 1), points }
}

function arrow(a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y
  const distance = Math.hypot(dx, dy)
  if (!distance) return `M${a.x-24} ${a.y-24} c-40 -40 88 -40 48 -4`
  const x = (a.x + b.x) / 2 + dy * 32 / distance
  const y = (a.y + b.y) / 2 - dx * 32 / distance
  const trim = 1 / Math.max(Math.abs(b.x - x) / 46, Math.abs(b.y - y) / 28)
  return `M${a.x} ${a.y} Q${x} ${y} ${b.x + trim*(x-b.x)} ${b.y + trim*(y-b.y)}`
}

function point(e: PointerEvent<SVGSVGElement>) {
  return new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse())
}

export function TraceHeap({ frame, changes, target, onTarget }: {
  frame: Frame, changes: Set<string>, target: string, onTarget?: (id: string) => void
}) {
  const { t } = useLanguage()
  const marker = useId()
  const [stroke, draw] = useState<{ id: number, path: string }>()
  const ids = Object.keys(frame.heap_nodes)
  const links: Link[] = []
  for (const [name, to] of Object.entries(frame.pointer_edges)) {
    const [from, field] = name.split('.')
    if (to && field && ids.includes(from)) links.push({ name, from, field, to })
  }
  const { width, height, points } = layout(ids, links)
  const title = t('堆节点与指针', 'Heap nodes and pointers')
  const nodes = ids.map(id => {
    const [value, ...fields] = frame.heap_nodes[id].split(', ')
    return { id, label: id + ' · ' + value, details: fields.join(', '), ...points.get(id)! }
  })
  const expanded = nodes.filter(node => node.label.length > 10 || node.details.length > 10)
  return <>
    <div className="om-heap">
      <svg role="img" aria-label={title} width={width} height={height} data-fit={width <= 324} viewBox={`0 0 ${width} ${height}`}
        style={{ touchAction: onTarget ? 'none' : 'auto' }}
        onPointerDown={e => {
          if (!onTarget || stroke) return
          if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId)
          const { x, y } = point(e)
          draw({ id: e.pointerId, path: `M${x} ${y}` })
        }}
        onPointerMove={e => {
          if (!stroke || stroke.id !== e.pointerId) return
          const { x, y } = point(e)
          draw({ ...stroke, path: stroke.path + ` L${x} ${y}` })
        }}
        onPointerCancel={e => { if (stroke?.id === e.pointerId) draw(undefined) }}
        onPointerUp={e => {
          if (!stroke || stroke.id !== e.pointerId) return
          draw(undefined)
          const { x, y } = point(e)
          for (const [id, p] of points)
            if (Math.abs(p.x-x) <= 44 && Math.abs(p.y-y) <= 26) onTarget?.(id)
        }}>
        <title>{title}</title>
        <desc>{[...ids.map(id => id + ' · ' + frame.heap_nodes[id]), ...links.map(link => link.name + ' → ' + link.to)].join(', ')}</desc>
        <defs>
          {['ink-primary', 'accent', 'status-warn-fg'].map(tone =>
            <marker key={tone} id={marker + tone} markerWidth="5" markerHeight="5" refX="4" refY="2.5" orient="auto">
              <path d="M0 0 L5 2.5 L0 5Z" fill={`var(--${tone})`} />
            </marker>)}
        </defs>
        {links.map(({ name, from, to }) =>
          <path key={name} data-change={changes.has(name)} stroke="currentColor" fill="none"
            strokeWidth={changes.has(name) ? 2.5 : 1.5} d={arrow(points.get(from)!, points.get(to)!)}
            markerEnd={`url(#${marker}${changes.has(name) ? 'accent' : 'ink-primary'})`}><title>{name} → {to}</title></path>)}
        {nodes.map(({ id, x, y, label, details }) =>
          <g key={id} data-node={id} transform={`translate(${x}, ${y})`} textAnchor="middle">
            <title>{id} · {frame.heap_nodes[id]}</title>
            <rect x="-43" y="-24" width="86" height="48" rx="8" fill={target === id ? 'var(--status-warn-bg)' : 'var(--bg-surface)'}
              stroke={target === id ? 'var(--status-warn-fg)' : 'var(--ink-muted)'} strokeWidth={target === id ? 3 : 1}/>
            <text y={details ? -3 : 5}>{label.length <= 10 ? label : label.slice(0, 9) + '…'}</text>
            <text y="14" fill="var(--ink-muted)">{details.length <= 10 ? details : details.slice(0, 9) + '…'}</text>
          </g>)}
        {stroke && <path d={stroke.path} fill="none" stroke="var(--status-warn-fg)" strokeWidth="3" markerEnd={`url(#${marker}status-warn-fg)`} />}
      </svg>
    </div>
    {expanded.map(({ id }) => <code key={id}>{id} · {frame.heap_nodes[id]}</code>)}
  </>
}
