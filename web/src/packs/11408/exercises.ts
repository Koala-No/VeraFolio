import type { Problem, SampleChapter } from '../exercises'

function choice(prompt: string, options: (string | number)[], result: number | string,
  explanation: string, hint?: string, step?: string): Problem {
  const labels = options.map(String)
  const index = labels.indexOf(String(result))
  if (index < 0 || labels.length !== 4 || new Set(labels).size !== 4) throw new Error('请核对样章选项和计算结果。' + prompt)
  return { prompt, options: labels, answer: 'ABCD'[index], explanation, hints: hint && step ? [hint, step] : undefined }
}

const ring = [
  '```verafolio-svg',
  '<svg viewBox="0 0 340 106"><title>循环队列的回绕</title><desc>从 6 经过 7 和 0，在空位 1 停下。</desc>',
  ...Array.from({ length: 8 }, (_, i) => {
    const x = 30 + i * 40
    const tone = [6,7,0].includes(i) ? 'accent' : 'muted'
    return `<g class="${tone}"><path d="M${x-17} 32h34v32h-34z" stroke-width="2"/><text x="${x}" y="54" text-anchor="middle">${i}</text></g>`
  }),
  '<text x="270" y="21" text-anchor="middle">front</text><text x="70" y="21" text-anchor="middle">rear</text>',
  '<path class="accent" stroke-width="2" d="M270 70h40v21H30V70m-5 7 5-7 5 7"/></svg>',
  '```',
].join('\n')

const circular = '循环队列保留一个空位，front 指向队首，rear 指向下一写入位。'
const direction = '从 front 沿下标递增的方向数，走到数组末端就回到 0。'
const queue = [
  choice(circular + '数组长度为 8，front 为 6，rear 为 1。队列里有几个元素？', [2,3,4,5], (1-6+8)%8,
    '从 6 出发，已占用的下标是 6、7、0。下标 1 还没有写入，所以队长是 (1 − 6 + 8) mod 8 = 3。\n\n' + ring,
    direction, '下标 1 是下一次写入位置，计数到它之前就停。'),
  choice(circular + '数组长度为 10，front 为 8，队列里有 4 个元素。rear 为多少？', [1,4,2,3], (8+4)%10,
    '起点 8 加上队长 4 后取模，rear = (8 + 4) mod 10 = 2。', direction, '从 8 走两格回到 0，还要再走两格。'),
  choice(circular + '数组长度为 12，rear 为 3，队列里有 5 个元素。front 为多少？', [10,8,9,11], (3-5+12)%12,
    '从空位 3 反向走 5 格，front = (3 − 5 + 12) mod 12 = 10。', '已知写入位和队长，要逆着入队方向走。', '从 3 退到 0 后，还有两格要回绕。'),
]

function linear(stack: boolean) {
  const [name, put, take, rule] = stack ? ['栈','入栈','出栈','后进先出'] : ['队列','入队','出队','先进先出']
  return [[2,5,7,9], [4,1,9,3], [7,8,5,2]].map((values,i) => {
    const pending = values.slice(0,3)
    const remove = () => stack ? pending.pop()! : pending.shift()!
    const first = remove()
    pending.push(values[3])
    const second = remove()
    const target = i === 0 ? '第二次取出的值' : i === 1 ? '此时下一个将被取出的值' : '两次取出的值之和'
    const result = i === 0 ? second : i === 1 ? remove() : first + second
    const options = i === 2 ? [12,7,15,10] : i === 0 ? [values[3],values[1],values[2],values[0]] : values
    return choice(`空${name}依次${put} ${values.slice(0,3).join("、")}，${take}一次，再${put} ${values[3]}，再${take}一次。${target}是多少？`,
      options, result, `${name}遵循${rule}。两次依次取出 ${first} 和 ${second}，${target}是 ${result}。`,
      `先标出${name}取数的一端。`, `第一次取出的是 ${first}。把新值放进去再看可以从哪一端取出。`)
  })
}

function traversal(breadth: boolean) {
  const name = breadth ? '广度优先搜索（BFS）' : '深度优先搜索（DFS）'
  const hint = breadth ? '先完成当前层，再进入下一层。' : '只要还有未访问的邻居，就沿当前路径往下走。'
  return ['AB AC BD CE','AC AD CB CE','AB AD BC CE'].map((edges,i) => {
    const list = edges.split(' ')
    const visits: string[] = []
    const pending = ['A']
    while (pending.length) {
      const current = pending.shift()!
      visits.push(current)
      const children = list.filter(e => e[0] === current).map(e => e[1])
      if (breadth) pending.push(...children)
      else pending.unshift(...children)
    }
    const at = [2,3,4][i]
    return choice(`有向图只有 ${list.map(e => e[0] + "→" + e[1]).join("、")} 这些边。由 A 做${name}，邻居按字母升序访问。第 ${at+1} 个访问的顶点是谁？`,
      i === 0 ? ['B','E','D','C'] : ['B','C','D','E'], visits[at], `${hint}访问顺序是 ${visits.join(" → ")}，第 ${at+1} 个是 ${visits[at]}。`,
      hint, `先写 A、${visits[1]}，再决定是转向同层顶点还是走向子节点。`)
  })
}

function binary(target: number, options: number[]) {
  const values = [1,3,5,8,10,14,16,23,25,34]
  const path = []
  let low = 0, high = values.length - 1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    path.push(values[mid])
    if (values[mid] === target) break
    if (values[mid] < target) low = mid + 1
    else high = mid - 1
  }
  return choice(`对升序数组 [${values.join(", ")}] 做二分查找。采用闭区间，中点下取整。查找 ${target} 共需比较几个中点？`,
    options, path.length, `依次与 ${path.join("、")} 比较，共 ${path.length} 次。`,
    '比较后将中点排除在下一轮搜索区间之外。', '第一次中点是下标 4，对应值 10。')
}

function hashing(key: number, taken: number[], options: number[]) {
  const path = [key % 7]
  while (taken.includes(path.at(-1)!)) path.push((path.at(-1)!+1)%7)
  return choice(`散列表有 7 个槽，从 0 编号。哈希函数是 key mod 7，线性探测步长为 1。下标 ${taken.join("、")} 已占用。插入 ${key} 时写入几号槽？`,
    options, path.at(-1)!, `探测顺序为 ${path.join(" → ")}，首个空槽是 ${path.at(-1)}。`,
    '从哈希地址逐个向后试，超过末尾时回到下标 0。', `先计算初始地址 ${key} mod 7 = ${key%7}。`)
}

function paging(policy: 'FIFO' | 'LRU') {
  const lru = policy === 'LRU'
  const rule = lru ? '命中时把该页移到最近使用的一端。' : '命中时不改变装入顺序。'
  return [[1,2,3,1,4,1], [4,1,2,4,3], [3,2,3,4,2,1,3,2]].map((sequence,i) => {
    const capacity = i === 2 ? 2 : 3
    const frames: number[] = [], misses: number[] = [], evicted: number[] = []
    for (const page of sequence) {
      const index = frames.indexOf(page)
      if (index < 0) {
        misses.push(page)
        if (frames.length === capacity) evicted.push(frames.shift()!)
      } else if (lru) frames.splice(index,1)
      else continue
      frames.push(page)
    }
    const victim = i === 1
    const result = victim ? evicted[0] : misses.length
    return choice(`初始有 ${capacity} 个空页框。按 ${sequence.join("、")} 访问页面，使用 ${policy} 页面置换算法。${victim ? "第一次换出的页号是多少？" : "包括首次装入在内，共有几次缺页？"}`,
      victim ? [4,2,1,3] : i === 0 ? [3,4,5,6] : [7,5,6,8], result,
      `${rule}依次缺页的页号为 ${misses.join("、")}，共 ${misses.length} 次。依次换出 ${evicted.join("、")}。`,
      '按时间顺序维护页框内容，访问的页不在其中时才计一次缺页。', rule)
  })
}

function deadlock(waits: number[]) {
  const blocked = waits.filter((_, i) => {
    let next = i+1
    for (let k = 0; k < waits.length && next; k++) next = waits[next-1]
    return next !== 0
  }).length
  const edges = waits.map((p,i) => p ? `P${i+1} 等待 P${p}` : `P${i+1} 无需等待`).join('，')
  return choice(`每种资源只有一份，进程结束后释放所持资源，不可抢占。${edges}。有几个进程因死锁无法完成（包括被环阻塞的进程）？`,
    [0,2,3,4], blocked, `能结束的进程先释放资源，反复移除可完成的进程，最后剩下 ${blocked} 个。`,
    '先在等待图里找出无需等待的进程。', '删去能完成的进程及其关联边，再检查能否继续删除。')
}

export const sample = {
  documentId: '76332844-8b31-43fe-ae31-f65176440801',
  subject: '408 样章',
  chapter: '数据结构与操作系统',
  label: ['体验 408 样章', 'Try the 408 chapter'] as const,
  area: '408',
  download: 'https://github.com/Koala-No/VeraFolio/releases/download/bank-11408-v2.0/VeraFolio-11408-MD-v2.zip',
  // Warm-ups never expose the questions used to certify independent answers.
  warmups: [
    choice('循环队列的数组长度为 9。若始终保留一个空位来区分队空与队满，最多能存几个元素？',
      [7,8,9,10], 9-1, '数组有 9 个位置，其中 1 个必须留空，最多存 9 − 1 = 8 个元素。'),
    choice('从空栈开始依次压入 1、2、3。允许在两次压入之间弹出。以下哪种弹出顺序不可能出现？',
      ['123','213','321','312'], '312', '如果 3 第一个弹出，1 和 2 都还在栈中。2 位于 1 上方，所以必须先弹出 2。'),
    choice('向空队列依次加入甲、乙、丙。取出两人后，丁加入队尾。谁在队首？',
      ['丙','甲','乙','丁'], '丙', '队列先进先出，离开的是甲、乙，丙排在新来的丁之前。'),
    choice('无权无向图只有 A 与 B、A 与 C、B 与 D、D 与 E 四条边。从 A 开始广度优先搜索，E 到 A 的最短距离为几条边？',
      [1,2,3,4], 3, 'A 在第 0 层，B 和 C 在第 1 层，D 在第 2 层，E 在第 3 层。'),
    choice('从 A 沿有向边 A→B、A→C、B→D 深度优先搜索，先访问 B。完成 D 后应先回到哪个顶点？',
      ['A','B','C','D'], 'B', 'DFS 从当前路径的末端回溯。访问 D 时路径为 A→B→D，D 的父节点是 B。'),
    binary(34,[1,3,2,4]),
    hashing(14,[0,1],[1,0,2,4]),
    choice('两个页框已装入 5、8。依次访问 5、8、5 后调入 9，LRU 会换出哪个页号？',
      [8,5,9,'不换出'], 8, '最后一次访问 5 比访问 8 更晚。LRU 淘汰最久未访问的 8。'),
    choice('两个页框先装入 5，再装入 8。命中 5 后要调入 9，FIFO 会换出哪个页号？',
      [8,9,5,'不换出'], 5, 'FIFO 只比较装入的先后。最近访问过 5 也不改变它最先装入的事实。'),
    deadlock([2,3,4,1]),
  ],
  topics: [
    { id:'ring', topic:'循环队列', cue:/循环队列|circular queue/i, lesson:circular + '队长等于 (rear − front + 数组长度) mod 数组长度。', questions:queue },
    { id:'stack', topic:'栈的出入顺序', cue:/后进先出|先进后出|入栈|出栈|\bLIFO\b/i, lesson:'栈的插入和删除都在栈顶进行，遵循后进先出的顺序。', questions:linear(true) },
    { id:'queue', topic:'队列的出入顺序', cue:/队列.{0,18}先进先出|先进先出.{0,18}队列|入队|出队/, lesson:'队列在一端插入、另一端删除。按先进先出的顺序出队。', questions:linear(false) },
    { id:'bfs', topic:'广度优先搜索', cue:/广度优先|宽度优先|\bBFS\b/i, lesson:'广度优先搜索（BFS）用队列按层访问顶点。已发现的顶点不重复入队。', questions:traversal(true) },
    { id:'dfs', topic:'深度优先搜索', cue:/深度优先|\bDFS\b/i, lesson:'深度优先搜索（DFS）沿未访问的相邻顶点深入，走到末端后回溯。', questions:traversal(false) },
    { id:'binary', topic:'二分查找', cue:/二分查找|折半查找|binary search/i, lesson:'二分查找每次比较升序区间的中点，排除不含目标的一半。未找到时，区间最终变空。',
      questions:[binary(14,[3,4,2,5]),binary(25,[4,1,2,3]),binary(33,[1,2,4,3])] },
    { id:'hash', topic:'线性探测', cue:/线性探测|线性探查|linear probing/i, lesson:'散列表处理冲突时，线性探测法从初始位置逐个检查后继槽，必要时回到表头。',
      questions:[hashing(17,[3,4],[3,5,4,0]),hashing(20,[6,0,1],[1,6,0,2]),hashing(19,[5,2,1],[6,0,5,2])] },
    { id:'lru', topic:'LRU 页面置换', cue:/\bLRU\b|最近最少使用/i, lesson:'LRU 页面置换淘汰最久未使用的页，命中也要更新最近使用时间。', questions:paging('LRU') },
    { id:'fifo', topic:'FIFO 页面置换', cue:/^(?=.*(?:置换|页面|页框|缺页|LRU|paging|replacement)).*\bFIFO\b|先进先出.{0,8}置换/i, lesson:'FIFO 页面置换淘汰最早装入的页，命中不改变装入顺序。', questions:paging('FIFO') },
    { id:'deadlock', topic:'死锁与等待图', cue:/死锁|deadlock/i, lesson:'每类资源仅有一个实例时，等待图中的环代表死锁。等待环上进程释放资源的其他进程也可能无法完成。',
      questions:[deadlock([2,1,4,0]),deadlock([2,3,0,1]),deadlock([2,3,2,0])] },
  ],
} satisfies SampleChapter
