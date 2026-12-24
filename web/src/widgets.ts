import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5'

type Element = DefaultTreeAdapterTypes.Element

export class WidgetError extends Error {}

function check(valid: unknown): asserts valid {
  if (!valid) throw new WidgetError()
}

function attr(element: Element, name: string) {
  return element.attrs.find(a => a.name === name)?.value
}

function label(element: Element) {
  return element.childNodes.some(n => 'value' in n && n.value.trim())
}

function markup(source: string, tags: string[], attributes: string[]) {
  const fragment = parseFragment(source, { onParseError: () => { throw new WidgetError() } })
  const elements: Element[] = []
  function visit(nodes: DefaultTreeAdapterTypes.ChildNode[], depth: number) {
    check(depth <= 16)
    for (const node of nodes) {
      if ('value' in node) continue
      check('tagName' in node && tags.includes(node.tagName) && elements.length < 160)
      elements.push(node)
      for (const a of node.attrs) check(!a.prefix && attributes.includes(a.name))
      visit(node.childNodes, depth + 1)
    }
  }
  visit(fragment.childNodes, 0)
  return { elements, fragment }
}

function decimal(text: string) {
  check(/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text))
  const value = Number(text)
  number(value)
  return value
}

function svg(source: string) {
  const { elements, fragment } = markup(source,
    'svg title desc g path circle ellipse rect line polygon polyline text tspan'.split(' '),
    'xmlns viewBox class x y x1 y1 x2 y2 cx cy r rx ry width height d points transform stroke-width text-anchor'.split(' '))
  const [root] = elements
  check(root?.tagName === 'svg' && fragment.childNodes.length === 1)
  const box = attr(root, 'viewBox')?.trim().split(/\s*,\s*|\s+/).map(decimal)
  check(box?.length === 4 && box[2] > 0 && box[3] > 0)
  for (const name of ['title', 'desc']) check(elements.some(el =>
    el.parentNode === root && el.tagName === name && label(el)))
  check(elements.some(el => ['path', 'circle', 'ellipse', 'rect', 'line', 'polygon', 'polyline', 'text'].includes(el.tagName)))
  for (const el of elements) {
    check(el === root || el.tagName !== 'svg')
    const theme = attr(el, 'class')
    if (theme !== undefined) check(['accent', 'ink', 'muted', 'shade'].includes(theme))
  }
  return { kind: 'svg', content: serialize(fragment) } as const
}

function mermaid(source: string) {
  check(/^(?:(?:graph|flowchart) +(TD|TB|BT|LR|RL)|mindmap|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram)[ \t]*[;\n\r]\s*\S/.test(source))
  check(source.length <= 6000 && source.split(/[;\n]/).length <= 96)
  check(!/[<%&@\\]|:\/\/|\b(click|style|classDef|linkStyle|href|url|links?|callback|javascript|data\s*:)\b/i.test(source))
  return { kind: 'mermaid', content: source } as const
}

function object(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.includes(k)))
}

function json(source: string): unknown {
  try {
    return JSON.parse(source)
  } catch (error) {
    if (error instanceof SyntaxError) throw new WidgetError()
    throw error
  }
}

function chart(source: string) {
  const plot = json(source)
  object(plot, ['type', 'data'])
  check(typeof plot.type === 'string' && ['bar', 'line', 'doughnut', 'pie'].includes(plot.type))
  object(plot.data, ['labels', 'datasets'])
  const { labels, datasets } = plot.data
  const name = (s: unknown) => typeof s === 'string' && s.trim() && s.length <= 60 && !/=>|\bfunction\b/.test(s)
  check(Array.isArray(labels) && labels.length && labels.length <= 100 && labels.every(name))
  check(Array.isArray(datasets) && datasets.length && datasets.length <= 8)
  for (const series of datasets) {
    object(series, ['data', 'label'])
    check(name(series.label) && Array.isArray(series.data) && series.data.length === labels.length &&
      series.data.every(n => Number.isFinite(n) && Math.abs(n) < 1e100))
  }
  return { kind: 'chart', content: plot } as const
}

// Compile arithmetic to a bounded stack program. No expression is interpreted as JavaScript.
function formula(text: string, names: string[]) {
  check(text.length <= 200)
  const tokens = text.match(/\d+(?:\.\d+)?|[a-zA-Z]\w*|\S/g)
  check(tokens && tokens.length <= 80)
  const program: (number | string)[] = []
  let pos = 0
  const input = tokens
  const precedence = new Map([['+', 1], ['-', 1], ['*', 2], ['/', 2], ['^', 4]])
  function expression(min: number) {
    const token = input[pos++]
    if (token === '-') {
      program.push(0)
      expression(3)
      program.push('-')
    } else if (token === '(' || ['sin', 'cos', 'sqrt', 'exp', 'ln'].includes(token)) {
      if (token !== '(') check(input[pos++] === '(')
      expression(1)
      check(input[pos++] === ')')
      if (token !== '(') program.push(token)
    } else if (Number.isFinite(Number(token))) program.push(Number(token))
    else {
      check(names.includes(token))
      program.push('$' + token)
    }
    while (precedence.has(input[pos]) && precedence.get(input[pos])! >= min) {
      const op = input[pos++]
      expression(precedence.get(op)! + (op === '^' ? 0 : 1))
      program.push(op)
    }
  }
  expression(1)
  check(pos === tokens.length)
  return program
}

function number(value: unknown): asserts value is number {
  check(typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e6)
}

function geogebra(source: string) {
  const spec = json(source)
  object(spec, ['x_min', 'x_max', 'y_min', 'y_max', 'commands'])
  const { x_min, x_max, y_min, y_max, commands } = spec
  number(x_min)
  number(x_max)
  number(y_min)
  number(y_max)
  check(x_max - x_min >= .01 && y_max - y_min >= .01)
  check(Array.isArray(commands) && commands.length && commands.length <= 32)
  const points = new Set<string>()
  const functions = new Set<string>()
  const names = new Set<string>()
  const construction = commands.map(raw => {
    check(typeof raw === 'string' && raw.length <= 256)
    const cmd = raw.replace(/\s/g, '')
    const name = /^([A-Za-z]\w*)(?:\(x\))?=/.exec(cmd)?.[1]
    if (name) {
      check(!names.has(name) && name.length <= 12)
      names.add(name)
    }
    const point = /^(\w+)=\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(cmd)
    if (point) {
      const x = Number(point[2]), y = Number(point[3])
      check(name && x >= x_min && x <= x_max && y >= y_min && y <= y_max)
      points.add(name)
      return { kind: 'point', name, x, y }
    }
    const fn = /^\w+\(x\)=(.+)$/.exec(cmd)
    if (name && fn) {
      functions.add(name)
      return { kind: 'function', name, program: formula(fn[1], ['x']) }
    }
    const call = /^(?:[A-Za-z]\w*=)?(Segment|Line|Circle|Tangent)\(([^,]+),(\w+)\)$/.exec(cmd)
    check(call)
    const [, kind, a, b] = call
    if (kind === 'Tangent') {
      const x = decimal(a)
      check(functions.has(b) && x >= x_min && x <= x_max)
      return { kind, x, b }
    }
    check(points.has(a) && points.has(b) && a !== b)
    return { kind, a, b }
  })
  return { kind: 'geogebra', content: { x_min, x_max, y_min, y_max, construction } } as const
}

function html(source: string) {
  const { elements, fragment } = markup(source,
    'section div p strong small span label input select option output button'.split(' '),
    'aria-label for id type min max step value checked selected data-prompt data-formula'.split(' '))
  const names: string[] = []
  let reset = false
  let control = false
  for (const el of elements) {
    const id = attr(el, 'id')
    if (id !== undefined) {
      check(['input', 'select'].includes(el.tagName) && /^[A-Za-z]\w{0,20}$/.test(id) && !names.includes(id))
      names.push(id)
    }
    const type = attr(el, 'type')
    const prompt = attr(el, 'data-prompt')
    if (prompt !== undefined) check(el.tagName === 'button' && prompt.trim() && prompt.length <= 500)
    if (el.tagName === 'button') {
      check(label(el))
      if (type === 'reset') {
        check(!prompt && !reset)
        reset = true
      } else {
        check((type === undefined || type === 'button') && prompt)
        control = true
      }
    }
    if (el.tagName !== 'input' && el.tagName !== 'select') continue
    check(attr(el, 'aria-label')?.trim() || elements.some(l => l.tagName === 'label' && label(l) &&
      (id && attr(l, 'for') === id || attr(l, 'for') === undefined && el.parentNode === l)))
    if (el.tagName === 'input') {
      check(type === 'range' || type === 'checkbox')
      if (type === 'range') {
        const low = decimal(attr(el, 'min') ?? '0')
        const high = decimal(attr(el, 'max') ?? '100')
        const step = decimal(attr(el, 'step') ?? '1')
        const value = attr(el, 'value')
        if (value !== undefined) {
          const initial = decimal(value)
          check(initial >= low && initial <= high)
        }
        check(step > 0 && high - low >= step)
      }
    } else check(elements.filter(o => o.parentNode === el && o.tagName === 'option' && label(o)).length >= 2)
    control = true
  }
  check(control && reset)
  const programs = elements.filter(el => el.tagName === 'output').map(el => {
    const text = attr(el, 'data-formula')
    check(text)
    return formula(text, names)
  })
  return { kind: 'html', content: { markup: serialize(fragment), programs } } as const
}

const registry = { svg, mermaid, chart, geogebra, html }

export function parseWidget(kind: string, source: string) {
  check(Object.hasOwn(registry, kind) && source.length <= 16384 && source.trim())
  return registry[kind as keyof typeof registry](source.trim())
}
