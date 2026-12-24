import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrayExample, cTrace, listExample } from '../src/cTrace.ts'

test('C array reversal keeps prior slots and maps pointer writes to their source line', () => {
  const frames = cTrace(arrayExample, [])
  const last = frames.at(-1)!
  assert.deepEqual(frames[0].array_slots.a, ['1','2','3','4','5'])
  assert.deepEqual(last.array_slots.a, ['5','4','3','2','1'])
  const write = frames.find(frame => frame.array_slots.a[0] === '5')!
  assert.equal(write.stack_vars.left, '&a[0]')
  assert.match(arrayExample.split('\n')[write.line - 1], /\*left\s*=/)
  assert.equal(last.stdout, '5 4 3 2 1 ')
})

test('C++ list reversal and cyclic C links keep node identities', () => {
  const frames = cTrace(listExample, [])
  const last = frames.at(-1)!
  assert.deepEqual(last.heap_nodes, {n1:'1', n2:'2', n3:'3'})
  assert.equal(last.pointer_edges.head, 'n3')
  assert.equal(last.pointer_edges['n3.next'], 'n2')
  assert.equal(last.pointer_edges['n2.next'], 'n1')
  assert.equal(last.pointer_edges['n1.next'], null)
  assert.equal(frames[2].pointer_edges['n1.next'], 'n2')
  const ring = cTrace(`struct Node a = {4, NULL};
struct Node b = {7, &a};
struct Node *p = &a;
p->next = &b;
p->next->data = 9;`, []).at(-1)!
  assert.deepEqual(ring.heap_nodes, {n1:'4',n2:'9'})
  assert.deepEqual(ring.pointer_edges, {a:'n1',b:'n2',p:'n1','n1.next':'n2','n2.next':'n1'})
})

test('integer I/O, indexed aliases, loops and short-circuit decisions stay local', () => {
  const numbers = [2, 4, -7]
  const frames = cTrace(`#include <stdio.h>
int main(void) {
  int n, sum = 0;
  scanf("%d", &n);
  int a[3] = {0};
  int *p = &a[1];
  for (int i = 0; i < n; ++i) {
    std::cin >> p[i];
    if (p[i] < 0) continue;
    sum += a[i+1];
  }
  if (n == 2 || a[20]) printf("%d\\n", sum);
  std::cout << input[2]/2 << " " << -7%2 << std::endl;
  return 0;
  sum = 999;
}`, numbers)
  assert.deepEqual(numbers, [2,4,-7])
  assert.deepEqual(frames.at(-1)!.array_slots.a, ['0','4','-7'])
  assert.equal(frames.at(-1)!.stack_vars.sum, '4')
  assert.equal(frames.at(-1)!.stdout, '4\n-3 -1\n')
  assert.equal(frames.find(f => f.stdout)?.stdout, '4\n')
})

test('unsupported operations, invalid memory and runaway programs stop with a bounded diagnostic', () => {
  for (const [source, error] of [
    ['int a[3];\na[3]=0;', /Line 2.*bounds/],
    ['Node *p = nullptr; p->next = nullptr;', /null/i],
    ['int x; x++;', /uninitialized/i],
    ['int x=2147483647; ++x;', /32-bit/],
    ['int x = 10/0;', /zero/],
    ['int x; scanf("%d", &x);', /input/i],
    ['int x[50000000];', /64/],
    ['while(1) {}', /128/],
    ['for(;;);', /128/],
    ['Node *p = NULL; while(1) p = new Node(1);', /32/],
    ['int x=' + '('.repeat(500) + '1' + ')'.repeat(500) + ';', /nest/i],
    ['/* comment */\nint x = 1;\nif (0) { system("dir"); }', /Line 3/],
    ['#include <fstream>\nint x = 1;', /Line 1/],
  ] as const) assert.throws(() => cTrace(source, []), error, source)
  assert.throws(() => cTrace('int x=0;\nx = input[0];', [], zh => zh), /第 2 行.*越界/)
})
