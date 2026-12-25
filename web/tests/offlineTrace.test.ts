import { test } from 'node:test'
import assert from 'node:assert/strict'
import { programs } from './tracePrograms.ts'
import { offlineTrace } from '../src/offlineTrace.ts'

test('offline Python traces keep print output local to each step and bound its size', () => {
  const frames = offlineTrace('a = 1\nb = 2\nprint(a + b)\na = 4\nprint(a, input, None)\nprint()', [5, 8])
  const singleLine = offlineTrace('a = 1; b = 2; print(a + b)', [])
  assert.deepEqual(singleLine.map(frame => frame.line), [1, 1, 1])
  assert.equal(singleLine[2].stdout, '3\n')
  assert.throws(() => offlineTrace('a = 1\nb = 2; print(a @ b)', []), /Line 2/)
  assert.equal(frames[1].stdout, undefined)
  assert.equal(frames[2].event, 'io')
  assert.equal(frames[2].stdout, '3\n')
  assert.equal(frames[3].stdout, '3\n')
  assert.equal(frames[5].stdout, '3\n4 [5, 8] None\n\n')
  assert.throws(() => offlineTrace('print(input)\n'.repeat(40), Array(64).fill(1)), /4096/)
  assert.throws(() => offlineTrace('print(1) or unknown()', []), /Unsupported expression/)
})

test('node aliases survive a rotation and cyclic snapshots keep their original source lines', () => {
  const frames = offlineTrace(`# insert
root = Node(input[0])
root.right = Node(input[1])
pivot = root.right
pivot.left = root

root.right = None
root = pivot
root.left.value = 4
root.left = None`, [3, 5])
  assert.deepEqual(frames[0], { step: 1, line: 2, event: 'assign', array_slots: { input: ['3', '5'] },
    heap_nodes: { n1: '3' }, pointer_edges: { root: 'n1' }, stack_vars: {} })
  assert.deepEqual(frames[3].pointer_edges, { root: 'n1', pivot: 'n2', 'n1.right': 'n2', 'n2.left': 'n1' })
  assert.equal(frames[4].line, 7)
  assert.deepEqual(frames[6].pointer_edges, { root: 'n2', pivot: 'n2', 'n1.right': null, 'n2.left': 'n1' })
  assert.deepEqual(frames[6].heap_nodes, { n1: '4', n2: '5' })
  assert.deepEqual(frames[7].heap_nodes, { n2: '5' })
})

test('index assignments update aliases without rewriting prior steps or the given input', () => {
  const input = [12, 14, 9]
  const frames = offlineTrace(`stack = [input[0], 0, -1]
alias = stack
top = -2 % 3
alias[top] = input[-1]
input[0] = stack[top] - 1`, input)
  assert.deepEqual(frames[1].array_slots.alias, ['12', '0', '-1'])
  assert.deepEqual(frames[4].array_slots, { input: ['8', '14', '9'], stack: ['12', '9', '-1'], alias: ['12', '9', '-1'] })
  assert.deepEqual(input, [12, 14, 9])
})

test('user programs replay the same data structures offline', () => {
  function last(kind: keyof typeof programs) {
    const frames = offlineTrace(programs[kind], [3, 5, 8])
    assert.deepEqual(frames, offlineTrace(programs[kind], [3, 5, 8]))
    return frames.at(-1)!
  }
  assert.deepEqual(last('list').pointer_edges, { head: 'n1', tail: 'n2', 'n1.next': 'n2', 'n2.prev': 'n1', 'n2.next': null })
  assert.deepEqual(last('ring').stack_vars, { front: '1', rear: '0' })
  assert.deepEqual(last('stack').stack_vars, { top: '0', popped: '5' })
  const tree = last('avl')
  assert.equal(tree.pointer_edges.root, 'n2')
  assert.equal(tree.pointer_edges['n2.left'], 'n1')
  assert.equal(tree.pointer_edges['n2.right'], 'n3')
  assert.equal(tree.heap_nodes.n2, '5, balance=0')
  const leaves = last('bplus')
  assert.equal(leaves.pointer_edges['n2.next'], 'n3')
  assert.deepEqual(leaves.array_slots['n3.keys'], ['5', '8'])
  assert.equal(last('graph').pointer_edges['n3.edge0'], 'n1')
})

test('offline runs reject invalid expressions, unknown access and out-of-range writes', () => {
  for (const source of [
    '# empty', 'for = 5', 'while True:', 'x = __proto__', 'x = window', 'x = 1; alert(0)', 'x = Node(5',
    'a = 1\n b = 3', 'x = input[-4]', 'input[3] = 7', 'x = Node(5)\nx.value = x', 'a = None\na.next = 1',
    'a = 1\na[0] = 2', 'a = 1 % 0', 'x = 9007199254740991 + 1',
  ]) assert.throws(() => offlineTrace(source, [1, 2, 3]), /Line \d+:/, source)
})

test('offline runs bound source, parsing, steps, allocations and list size', () => {
  assert.equal(offlineTrace('x = 1\n'.repeat(128), []).length, 128)
  assert.throws(() => offlineTrace('x = 1\n'.repeat(129), []), /128 steps/)
  assert.throws(() => offlineTrace('x = Node(1)\n'.repeat(33), []), /32 nodes/)
  assert.throws(() => offlineTrace('x = [' + '0,'.repeat(64) + '0]', []), /64 items/)
  assert.throws(() => offlineTrace('x = ' + '-'.repeat(256) + '1', []), /256 tokens/)
  assert.throws(() => offlineTrace('#'.repeat(8193), []), /8192 characters/)
  for (const input of [Array(65).fill(1), [0.5], [2 ** 31]])
    assert.throws(() => offlineTrace('x = 1', input), /32-bit integers/)
})

test('offline snapshots honor the same field limits as VerificationSandbox', () => {
  const names = Array.from({ length: 65 }, (_, i) => 'v' + i)
  assert.throws(() => offlineTrace(names.map(name => name + ' = 1').join('\n'), []), /64 variables/)
  assert.throws(() => offlineTrace(names.map(name => name + ' = input').join('\n'), []), /32 lists/)
  const fields = names.map(name => 'head.' + name + ' = 42')
  assert.throws(() => offlineTrace(['head = Node(1)', ...fields].join('\n'), []), /200 characters/)
})
