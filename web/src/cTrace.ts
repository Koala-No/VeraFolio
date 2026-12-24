import type { Translate } from './language'
import type { Frame } from './offlineTrace'

export const arrayExample = `int main() {
  int a[] = {1, 2, 3, 4, 5};
  int *left = a, *right = &a[4];
  while (left < right) {
    int temp = *left;
    *left = *right;
    *right = temp;
    ++left;
    --right;
  }
  for (int i = 0; i < 5; ++i)
    printf("%d ", a[i]);
  return 0;
}`

export const listExample = `Node *head = new Node(1);
head->next = new Node(2);
head->next->next = new Node(3);
Node *prev = nullptr;
while (head != nullptr) {
  Node *next = head->next;
  head->next = prev;
  prev = head;
  head = next;
}
head = prev;`

type Link = { id: string, value: number, next: Link | null, alive: boolean }
type Block = { name: string, slots: (number | undefined)[], scalar: boolean, alive: boolean }
type Pointer = { block: Block, index: number }
type Value = number | Pointer | Link | null
type Binding = Block | { kind: 'int*', value?: Pointer | null } | { kind: 'Node*' | 'Node', value?: Link | null }
type Ref = { get: () => Value, set?: (value: Value) => void, address?: Pointer | Link }
type Operand = Value | Ref
type Expr = () => Operand
type Action = () => void
type Statement = () => 'break' | 'continue' | 'return' | void
const precedence = new Map(['||','&&','== !=','< > <= >=','+ -','* / %']
  .flatMap((ops, level) => ops.split(' ').map(op => [op,level + 1] as const)))

// Parse only the supported syntax. Each closure acts on our bounded memory, never on the host.
export function cTrace(source: string, input: number[], t: Translate = (_, en) => en): Frame[] {
  let line = 1
  function fail(zh: string, en: string): never {
    throw new Error(t('第 ' + line + ' 行，', 'Line ' + line + ': ') + t(zh, en))
  }
  if (source.length > 8192) fail('代码最多 8192 个字符', 'Use at most 8192 characters')
  if (input.length > 64) fail('最多输入 64 个整数', 'Supply at most 64 integers')
  function integer(v: Value) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < -2147483648 || v > 2147483647)
      fail('需要 32 位有符号整数', 'Expected a signed 32-bit integer')
    return v
  }
  const bindings = new Map<string, Binding>([['input', {name:'input', scalar:false, slots:input.map(integer), alive:true}]])
  const frames: Frame[] = []
  let allocated = 0, stdin = 0, stdout = ''
  function link(value: number, next: Link | null): Link {
    if (allocated === 32) fail('最多创建 32 个节点', 'Limit of 32 nodes exceeded')
    return { id:'n' + ++allocated, value, next, alive:true }
  }
  function snapshot(event: string) {
    if (frames.length === 128) fail('最多执行 128 步', 'Limit of 128 steps exceeded')
    const frame: Frame = {step:frames.length+1, line, event, stack_vars:{}, array_slots:{},
      pointer_edges:{}, heap_nodes:{}, stdout}
    const nodes = new Set<Link>()
    const display = (value: number | undefined) => value === undefined ? '?' : String(value)
    for (const [name, binding] of bindings) {
      if ('slots' in binding) {
        if (binding.scalar) frame.stack_vars[name] = display(binding.slots[0])
        else if (binding.slots.length) frame.array_slots[name] = binding.slots.map(display)
      } else if (binding.value === undefined) frame.stack_vars[name] = '?'
      else if (binding.kind === 'int*') {
        const ptr = binding.value
        frame.stack_vars[name] = ptr ? '&' + ptr.block.name + (ptr.block.scalar ? '' : '[' + ptr.index + ']') : 'null'
      } else {
        if (binding.value) nodes.add(binding.value)
        frame.pointer_edges[name] = binding.value ? binding.value.id : null
      }
    }
    for (const node of nodes) {
      frame.heap_nodes[node.id] = String(node.value)
      frame.pointer_edges[node.id + '.next'] = node.next ? node.next.id : null
      if (node.next) nodes.add(node.next)
    }
    frames.push(frame)
  }

  function isRef(v: Operand): v is Ref { return !!v && typeof v === 'object' && 'get' in v }
  function read(v: Operand): Value { return isRef(v) ? v.get() : v }
  function write(target: Operand, value: Value) {
    if (!isRef(target) || !target.set) fail('左侧不可写', 'Expected a writable location')
    target.set(value)
  }
  function asLink(v: Value) {
    if (v === null || v === 0) return null
    if (typeof v === 'number' || !('id' in v)) fail('需要节点指针', 'Expected a node pointer')
    if (!v.alive) fail('节点已离开作用域', 'Expired node pointer')
    return v
  }
  function pointer(v: Value) {
    if (v === null) fail('不能访问空指针', 'Null pointer')
    if (typeof v === 'number' || !('block' in v)) fail('需要整数指针', 'Expected an integer pointer')
    if (!v.block.alive) fail('指针所指的变量已离开作用域', 'Expired pointer')
    return v
  }
  function offset(ptr: Pointer, by: number) {
    const index = ptr.index + by
    if (index < 0 || index > ptr.block.slots.length) fail('指针越界', 'Pointer out of bounds')
    return {block:ptr.block, index}
  }
  function initialized<T>(value: T | undefined): T {
    if (value === undefined) fail('不能读取未初始化的变量或元素', 'Read of uninitialized variable or element')
    return value
  }
  function cell(address: Pointer): Ref {
    const { block, index } = address
    if (index >= block.slots.length) fail('下标越界', 'Index out of bounds')
    return {address, get:()=>initialized(block.slots[index]), set:v=>{block.slots[index]=integer(v)}}
  }
  function variable(name: string): Operand {
    const b = bindings.get(name)
    if (!b) fail('未定义 ' + name, 'Undefined name: ' + name)
    if ('slots' in b) {
      const start = {block:b, index:0}
      return b.scalar ? cell(start) : start
    }
    if (b.kind === 'Node') return { address:b.value!, get:()=>b.value! }
    return {get:()=>initialized(b.value), set:v=>{
      if (b.kind === 'int*') b.value = v === 0 || v === null ? null : pointer(v)
      else b.value = asLink(v)
    }}
  }
  function binary(a: Value, op: string, b: Value): Value {
    if (op === '==' || op === '!=') {
      const same = (a === 0 ? null : a) === (b === 0 ? null : b)
        || (!!a && !!b && typeof a === 'object' && typeof b === 'object'
          && 'block' in a && 'block' in b && a.block === b.block && a.index === b.index)
      return Number(same === (op === '=='))
    }
    if (a && typeof a === 'object' && 'block' in a) {
      if (typeof b === 'number' && (op === '+' || op === '-')) return offset(pointer(a), op === '+' ? b : -b)
      if (pointer(a).block !== pointer(b).block || !['-','<','<=','>','>='].includes(op))
        fail('只能比较同一数组中的指针', 'Expected pointers into the same array')
      return binary(a.index, op, pointer(b).index)
    }
    const x = integer(a), y = integer(b)
    if (!y && (op === '/' || op === '%')) fail('除数不能为零', 'Division by zero')
    switch (op) {
      case '+': return integer(x+y)
      case '-': return integer(x-y)
      case '*': return integer(x*y)
      case '/': return integer(Math.trunc(x/y))
      case '%': return x%y
      case '<': return Number(x<y)
      case '>': return Number(x>y)
      case '<=': return Number(x<=y)
      case '>=': return Number(x>=y)
      default: throw new Error('Unknown operator ' + op)
    }
  }

  const tokens: {text:string, line:number}[] = []
  const lexer = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'|[A-Za-z_]\w*|\d+|\+\+|--|->|::|<<|>>|&&|\|\||[=!<>\-+*/%]=|\S|\n/g
  for (const [text] of source.matchAll(lexer)) {
    if (text === '\n') line++
    else if (text.startsWith('/*')) line += text.split('\n').length - 1
    else if (!text.startsWith('//')) tokens.push({text,line})
  }
  tokens.push({text:'',line})
  let pos = 0, depth = 0
  function peek() { line = tokens[pos].line; return tokens[pos].text }
  function take(text: string) {
    if (peek() !== text) return false
    pos++
    return true
  }
  function expect(text: string) {
    if (!take(text)) fail('应为 ' + text, 'Expected ' + text)
  }
  function name() {
    const word = peek()
    if (!/^[a-zA-Z]\w{0,31}$/.test(word) || /^(int|struct|if|else|while|for|return|break|continue|nullptr|NULL|new|Node|true|false)$/.test(word))
      fail('需要变量名', 'Expected an identifier')
    pos++
    return word
  }
  function enter() {
    if (++depth > 48) fail('嵌套最多 48 层', 'Limit of 48 nested expressions or blocks')
  }
  function makeNode(close: string): Expr {
    const value = expression()
    const next = take(',') ? expression() : null
    expect(close)
    return () => link(integer(read(value())), next ? asLink(read(next())) : null)
  }
  function step(target: Operand, op: string, post: boolean) {
    const old = read(target)
    const result = binary(old, op[0], 1)
    write(target, result)
    return post ? old : result
  }
  function primary(): Expr {
    const token = peek()
    if (take('(')) {
      const inner = expression()
      expect(')')
      return inner
    }
    if (take('nullptr') || take('NULL')) return () => null
    if (take('true') || take('false')) return () => Number(token === 'true')
    if (take('new')) {
      expect('Node')
      if (take('{')) return makeNode('}')
      expect('(')
      return makeNode(')')
    }
    if (/^(0|[1-9]\d*)$/.test(token)) {
      pos++
      const value = integer(Number(token))
      return () => value
    }
    if (['++','--','!','+','-','*','&'].includes(token)) {
      pos++
      if (token === '-' && take('2147483648')) return () => -2147483648
      const unary = expression(7)
      return () => {
        const operand = unary()
        if (token === '++' || token === '--') return step(operand, token, false)
        if (token === '&') {
          if (!isRef(operand) || !operand.address) fail('需要可取地址的变量或元素', 'Expected an addressable location')
          return operand.address
        }
        const value = read(operand)
        if (token === '*') return cell(pointer(value))
        if (token === '!') return Number(!value)
        return integer((token === '-' ? -1 : 1) * integer(value))
      }
    }
    const key = name()
    return () => variable(key)
  }
  function expression(min = 1): Expr {
    enter()
    let result = primary()
    let length = 0
    for (;;) {
      const op = peek(), left = result
      if (++length > 128) fail('表达式过长', 'Expression too long')
      if (take('[')) {
        const index = expression()
        expect(']')
        result = () => cell(offset(pointer(read(left())),integer(read(index()))))
      } else if (take('->') || take('.')) {
        const field = name()
        if (!['next','value','data','val'].includes(field)) fail('节点只有数值和 next 字段', 'Expected value or next')
        result = () => {
          const operand = left()
          const node = asLink(read(operand))
          if (!node) fail('不能访问空指针', 'Null pointer')
          if ((op === '.') !== (isRef(operand) && operand.address === node))
            fail('节点使用 .，指针使用 ->', 'Use . for nodes and -> for pointers')
          return field === 'next' ? {get:()=>node.next, set:v=>{node.next=asLink(v)}}
            : {get:()=>node.value, set:v=>{node.value=integer(v)}}
        }
      } else if (take('++') || take('--')) result = () => step(left(), op, true)
      else {
        const level = precedence.get(op)
        if (level === undefined || level < min) break
        pos++
        const right = expression(level + 1)
        result = () => {
          const a = read(left())
          if (op === '&&') return Number(!!a && !!read(right()))
          if (op === '||') return Number(!!a || !!read(right()))
          return binary(a, op, read(right()))
        }
      }
    }
    depth--
    return result
  }

  function declaration(): Action {
    const scalar = take('int')
    if (!scalar) { take('struct'); expect('Node') }
    const entries: Action[] = []
    do {
      const indirect = take('*'), key = name()
      let create: () => Binding
      if (scalar && !indirect && take('[')) {
        const size = peek() === ']' ? null : expression()
        expect(']')
        const initialize = take('=')
        const values: Expr[] = []
        if (initialize) {
          expect('{')
          if (peek() !== '}') do { values.push(expression()) } while (take(',') && peek() !== '}')
          expect('}')
        }
        create = () => {
          const n = size ? integer(read(size())) : values.length
          if (n < 1 || n > 64) fail('数组长度须为 1 到 64', 'Array size must be between 1 and 64')
          if (values.length > n) fail('初始值超过数组长度', 'Too many array initializers')
          const slots = Array.from({length:n}, (_,i) => i < values.length ? integer(read(values[i]())) : initialize ? 0 : undefined)
          return {name:key, slots, scalar:false, alive:true}
        }
      } else if (!scalar && !indirect) {
        take('=')
        const node = take('{') ? makeNode('}') : (expect('('), makeNode(')'))
        create = () => ({kind:'Node', value:asLink(read(node()))})
      } else {
        const initial = take('=') ? expression() : null
        create = () => {
          const value = initial ? read(initial()) : undefined
          if (!indirect) return {name:key, slots:[value === undefined ? undefined : integer(value)], scalar:true, alive:true}
          if (!scalar) return {kind:'Node*', value:value === undefined ? undefined : asLink(value)}
          return {kind:'int*', value:value === undefined ? undefined : value === null || value === 0 ? null : pointer(value)}
        }
      }
      entries.push(() => {
        if (bindings.has(key)) fail('变量重名 ' + key, 'Duplicate name: ' + key)
        if (bindings.size > 64) fail('最多 64 个变量', 'Limit of 64 variables exceeded')
        bindings.set(key, create())
      })
    } while (take(','))
    return () => entries.forEach(add => add())
  }
  function literal() {
    const s = peek()
    if (!/^(?:"(?:\\[nt\\"]|[^"\\])*"|'(?:\\[nt\\']|[^'\\])')$/.test(s))
      fail('需要字符串或字符常量', 'Expected a string or character literal')
    pos++
    return s.slice(1,-1).replace(/\\(.)/g, (_, c) => c === 'n' ? '\n' : c === 't' ? '\t' : c)
  }
  function emit(text: string) {
    if (stdout.length + text.length > 4096) fail('输出最多 4096 个字符', 'Limit of 4096 output characters')
    stdout += text
  }
  function nextInput() {
    if (stdin === input.length) fail('整数输入不足', 'Missing integer input')
    return input[stdin++]
  }
  function io(): Action {
    if (take('std')) expect('::')
    const operation = name()
    if (operation === 'scanf' || operation === 'printf') {
      expect('(')
      const format = literal()
      const args: Expr[] = []
      while (take(',')) args.push(expression())
      expect(')')
      if (format.split('%d').length !== args.length + 1 || format.replaceAll('%d','').includes('%')
        || (operation === 'scanf' && !/^(?:\s*%d)+\s*$/.test(format)))
        fail('请为每个整数使用一个 %d', 'Use one %d for each integer')
      return () => {
        if (operation === 'scanf') {
          for (const arg of args) write(cell(pointer(read(arg()))), nextInput())
        } else {
          let i = 0
          emit(format.replaceAll('%d', () => String(integer(read(args[i++]())))))
        }
      }
    }
    if (operation !== 'cin' && operation !== 'cout') fail('仅支持整数输入输出', 'Expected cin or cout')
    const actions: Action[] = []
    const op = operation === 'cin' ? '>>' : '<<'
    do {
      expect(op)
      if (operation === 'cin') {
        const target = expression()
        actions.push(()=>write(target(), nextInput()))
      } else if (/^["']/.test(peek())) {
        const text = literal()
        actions.push(()=>emit(text))
      } else {
        if (take('std')) expect('::')
        if (take('endl')) actions.push(()=>emit('\n'))
        else {
          const item = expression()
          actions.push(()=>emit(String(integer(read(item())))))
        }
      }
    } while (peek() === op)
    return () => actions.forEach(run => run())
  }
  function assignment(): Action {
    const lhs = expression(), op = peek()
    if (!['=','+=','-=','*=','/=','%='].includes(op)) return () => { read(lhs()) }
    pos++
    const rhs = expression()
    return () => {
      const target = lhs()
      const value = read(rhs())
      write(target, op === '=' ? value : binary(read(target), op[0], value))
    }
  }
  function action(): Action {
    const word = peek(), at = line
    const output = ['printf','scanf','std','cin','cout'].includes(word)
    let execute: Action
    if (['int','Node','struct'].includes(word)) execute = declaration()
    else if (output) execute = io()
    else {
      const ops = [assignment()]
      while (take(',')) ops.push(assignment())
      execute = () => ops.forEach(run => run())
    }
    return () => { line = at; execute(); snapshot(output ? 'io' : 'assign') }
  }
  function scope(body: Statement): Statement {
    return () => {
      const count = bindings.size
      const flow = body()
      for (const key of [...bindings.keys()].slice(count)) {
        const binding = bindings.get(key)!
        if ('slots' in binding) binding.alive = false
        else if (binding.kind === 'Node') binding.value!.alive = false
        bindings.delete(key)
      }
      return flow
    }
  }
  function block(loop: boolean): Statement {
    const sequence: Statement[] = []
    while (peek() && peek() !== '}') sequence.push(statement(loop))
    return scope(() => {
      for (const execute of sequence) {
        const flow = execute()
        if (flow) return flow
      }
    })
  }
  function statement(loop: boolean): Statement {
    enter()
    const result = parseStatement(loop)
    depth--
    return result
  }
  function parseStatement(loop: boolean): Statement {
    const word = peek(), at = line
    if (take(';')) return () => {}
    if (take('{')) {
      const body = block(loop)
      expect('}')
      return body
    }
    if (take('if') || take('while') || take('for')) {
      expect('(')
      const counted = word === 'for'
      const start = counted && peek() !== ';' ? action() : null
      if (counted) expect(';')
      const condition = counted && peek() === ';' ? null : expression()
      if (counted) expect(';')
      const increment = counted && peek() !== ')' ? action() : null
      expect(')')
      const test = () => {
        line = at
        const yes = !condition || !!read(condition())
        snapshot('condition')
        return yes
      }
      if (word === 'if') {
        const yes = scope(statement(loop))
        const no = take('else') ? scope(statement(loop)) : null
        return () => test() ? yes() : no?.()
      }
      const body = scope(statement(true))
      return scope(() => {
        start?.()
        while (test()) {
          const flow = body()
          if (flow === 'return') return flow
          if (flow === 'break') break
          increment?.()
        }
      })
    }
    if (take('break') || take('continue')) {
      if (!loop) fail('需要在循环中使用', 'Expected a loop')
      expect(';')
      return () => { line = at; snapshot(word); return word === 'break' ? 'break' : 'continue' }
    }
    if (take('return')) {
      const value = peek() === ';' ? null : expression()
      expect(';')
      return () => { line = at; if (value) integer(read(value())); snapshot('return'); return 'return' }
    }
    const run = action()
    expect(';')
    return run
  }
  while (/^#\s*include\s*<(stdio\.h|cstdio|iostream)>\s*$/.test(peek())) pos++
  if (take('using')) { expect('namespace'); expect('std'); expect(';') }
  const main = peek() === 'int' && tokens[pos+1].text === 'main'
  if (main) { pos += 2; expect('('); take('void'); expect(')'); expect('{') }
  const run = block(false)
  if (main) expect('}')
  if (peek()) fail('不支持此语句', 'Unsupported statement')
  run()
  if (!frames.length) fail('请输入可执行的语句', 'Enter an executable statement')
  return frames
}
