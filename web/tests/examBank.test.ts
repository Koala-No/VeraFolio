import test from 'node:test'
import assert from 'node:assert/strict'
import { detectCards, importBank } from '../src/packs/examBank.ts'
import { textUnits } from '../src/markdown.ts'

test('Loose cards preserve bilingual sections and fall back as a batch for ambiguous files', async () => {
  const source = '### Passage\nSource\n## Stem\nQueue?\n# Choices\nA. yes\nB. no\n### Answer Key\nB\n## Explanation\nprivate'
  const english = new File([source], 'queue.md')
  const chinese = new File(['题干：进栈？\r选项：甲乙\r答案：乙\r解析：隐藏'], '栈.txt')
  const cards = await detectCards([english, chinese], '408')
  assert.deepEqual(cards?.map(card => [card.material, card.stem, card.answer, card.solution]), [
    ['Source', 'Queue?\nA. yes\nB. no', 'B', 'private'], ['', '进栈？\n甲乙', '乙', '隐藏'],
  ])
  assert.equal(await detectCards([english, new File(['## Question\nLecture'], 'notes.md')], '408'), undefined)
  assert.equal(await detectCards([new File([source, '\n', source], 'mix.md')], '408'), undefined)
  const {items} = await importBank(new Map([[english.name, english]]))
  assert.equal(items[0].stem, cards?.[0].stem)
})

test('Compact lecture headings start new units except inside fenced examples', () => {
  const example = '# First\nText\n~~~md\n## Example\n~~~'
  assert.deepEqual(textUnits(example + '\n## Second\nMore', 'notes.md').map(unit => unit.text),
    [example, '## Second\nMore'])
})

const card = `---
paper_id: XC-2030
科目: 行测
模块: 资料分析
答案: A
待核项: []
---
# 标题
**关联材料**：[[XC-2030-m01|材料 1]]
<details><summary>本题材料</summary>
合计 30。
</details>
增长多少？ ![](../../_assets/chart.png)
**A.** 5 **B.** 7
<details>
<summary>答案与解析</summary>
**答案**：A
相减得出。
</details>
---
[[_考点/增长|增长]]`

test('LocalVault bank import separates folded solutions, material, topic links and figures', async () => {
  const path = 'Obsidian-v2/行测/2030/XC-2030-q001.md'
  const files = new Map([[path, new File([card], 'q001.md')],
    ['Obsidian-v2/_assets/chart.png', new File(['image'], 'chart.png')]])
  const {items:[q]} = await importBank(files)
  assert.equal(q.subject, '行测')
  assert.match(q.stem, /增长多少/)
  assert.doesNotMatch(q.stem, /答案|相减|合计/)
  assert.equal(q.material, '合计 30。')
  assert.deepEqual(q.links, ['XC-2030-m01', '_考点/增长'])
  assert.deepEqual(q.assets, ['Obsidian-v2/_assets/chart.png'])
  assert.equal(q.answer, 'A')
  assert.match(q.solution, /相减得出/)
  assert.equal(q.verification_status, 'unverified')
  assert.equal(q.suspended, false)
  files.set(path,new File([card.replace('[]','[待核]')],'q001.md'))
  assert.equal((await importBank(files)).items[0].suspended, true)
})

test('DeepTutor sections isolate source keys and hold suspect items out of grading', async () => {
  const flags = ['NO_ANSWER', 'STEM_MISSING', 'MODULE_UNRESOLVED', 'SOLUTION_MISALIGNED', '疑点', '待核']
  const files = new Map([...flags, ''].map((flag, i) => [`DeepTutor-v2/XC/XC-2030/q00${i}.md`, new File([
    `---\ndoc_type: 题目\n科目: 行测\n模块: 数量关系\n---\n## 材料 1\n十个\n## 题目\n余几？\n## 选项\nA. 1 B. 2\n## 参考答案\nB\n## 解析\n相减\n## 出处\n${flag}`,
  ], 'q.md')]))
  const {items} = await importBank(files)
  for (const q of items.slice(0, -1)) {
    assert.equal(q.verification_status, 'unverified')
    assert.ok(q.suspended)
  }
  const q = items.at(-1)!
  assert.equal(q.stem, '余几？\nA. 1 B. 2')
  assert.equal(q.material, '十个')
  assert.equal(q.answer, 'B')
  assert.equal(q.solution, '相减')
  assert.equal(q.suspended, false)
})

test('DeepTutor preserves the original review status even with a plausible answer', async () => {
  const statuses = ['原始校验: 待核', '原始校验: "\\u5f85\\u6838"', '原始校验: 已核\n待核项: ["NO_KEY"]',
    '原始校验: 未核', '原始校验: 已核']
  const files = new Map(statuses.map((status,i) => ['q00'+i+'.md',new File([
    '---\ndoc_type: 题目\n科目: 行测\n模块: 数量关系\n'+status+'\n---\n## 题目\n相加\n## 参考答案\nB',
  ],'q.md')]))
  const {items} = await importBank(files)
  assert.deepEqual(items.map(q => q.suspended), [true,true,true,false,false])
  assert.ok(items.every(q => q.verification_status === 'unverified'))
})

test('Missing stems and absent local assets cannot disclose or activate a key', async () => {
  const source = '---\ndoc_type: 题目\n科目: 408\n模块: 选择\n---\n## 选项\nA B\n## 参考答案\nprivate key\n## 出处\nbook'
  const {items:[broken,missing]} = await importBank(new Map([
    ['q001.md',new File([source],'q001.md')],
    ['q002.md',new File([card],'q002.md')],
  ]))
  assert.equal(broken.suspended,true)
  assert.doesNotMatch(broken.material + broken.stem, /private key/)
  assert.equal(missing.suspended,true)
  assert.equal(missing.missingImages,1)
})

test('A question under its title needs no extra stem heading and options alone do not make a stem', async () => {
  const files = new Map(['该缓冲区的逻辑结构应该是（）。', ''].map((prompt, i) => [
    'q00' + i + '.md', new File([[
      '---', 'doc_type: 题目', 'question_id: "DS-2009#q1"', '科目: 408', '模块: 单项选择题', '---',
      '', '# 2009年408（统考）第 1 题', '', prompt, '', '## 选项', 'A. 栈', 'B. 队列', 'C. 树', 'D. 图',
      '## 参考答案', 'B', '## 解析', '先进先出。',
    ].join('\r\n')], 'q.md'),
  ] as const))
  const {items:[q, missing]} = await importBank(files)
  assert.equal(q.stem, '该缓冲区的逻辑结构应该是（）。\nA. 栈\nB. 队列\nC. 树\nD. 图')
  assert.deepEqual(q.choice, {prompt:'该缓冲区的逻辑结构应该是（）。', options:['栈','队列','树','图']})
  assert.equal(q.suspended, false)
  assert.equal(missing.stem, '')
  assert.equal(missing.suspended, true)
})

test('Inline seven-choice keys work for a TXT passage and split Markdown cards with numbered metadata', async () => {
  const body = ['题干：七选五','[41] [42] [43] [44] [45]','选项：',
    ...[...'ABCDEFG'].map(letter => letter + '. Choice ' + letter)].join('\n')
  const files = new Map([['q001.txt',new File([body, '\n参考答案：A B C D E\n解析：顺序。'], 'q001.txt')]])
  for (const [i, field] of ['题号: 42', 'question_id: "EN-2025#q043"'].entries()) {
    const source = ['---','doc_type: 题目','模块: 选句',field,'---',body,'答案：' + 'EG'[i]].join('\n')
    files.set('split/q00' + i + '.md',new File([source], 'q.md'))
  }
  const {items} = await importBank(files)
  assert.deepEqual(items.map(q => q.seven?.keys), [[...'ABCDE'], ['', 'E', 'G', '', '']])
  assert.ok(items.every(q => !q.suspended))
})

test('A shared seven-choice passage is one practice item with ordered blanks and no inferred keys', async () => {
  const files = new Map<string, File>()
  function add(paper: string, number: number, key: string, passage = 'Walk', choices = 'ABCDEFG') {
    const rows = [...choices].map(letter => '- **' + letter + '.** Choice ' + letter).join('\n')
    const card = ['---', 'doc_type: 题目', '科目: 英语一', '模块: 选句', '题号: ' + number, '---',
      '## 材料', passage + ' (41-45)', rows, '## 题目', 'Clue ' + number, '## 参考答案', key].join('\n')
    files.set(paper + '/q0' + number + '.md', new File([card], 'q.md'))
  }
  for (let n = 41; n <= 45; n++) add('first', n, 'FAGBC'[n-41])
  add('second', 42, 'E')
  add('second', 43, '')
  add('second', 45, 'G', 'Different')
  add('third', 41, 'D', 'Order', 'ABCDEFGH')
  const {items} = await importBank(files)
  assert.equal(items.length, 4)
  assert.deepEqual(items[0].seven?.numbers, ['41','42','43','44','45'])
  assert.deepEqual(items[0].seven?.keys, [...'FAGBC'])
  assert.match(items[0].stem, /Clue 45/)
  assert.deepEqual(items[1].seven?.keys, ['','E','','',''])
  assert.deepEqual(items[2].seven?.keys, ['','','','','G'])
  assert.equal(items[3].seven, undefined)
})

test('A folder needs no manifest and preserves plain local questions under their relative paths', async () => {
  const body = '## 题目\nWhich season follows winter?\n## 选项\nA. Spring\nB. Winter\nC. Autumn\nD. Summer\n## 参考答案\nA'
  const files = new Map(['Root/A/year/q001.md','Root/B/year/q001.md','Root/.private/q001.md',
    'C:/personal/q001.md','Root/../q001.md'].map(path => [path, new File([body],'q001.md')]))
  files.set('Root/B/review.txt', new File(['题目：算式结果？\nA. 1\nB. 2\nC. 3\nD. 4\n答案：A'],'review.txt'))
  files.set('Root/README.md', new File(['Guide to the bank'],'README.md'))
  const {items} = await importBank(files, undefined, '408')
  assert.deepEqual(items.map(q => q.path),['Root/A/year/q001.md','Root/B/review.txt','Root/B/year/q001.md'])
  assert.deepEqual(items.map(q => q.subject),['408','408','408'])
  assert.equal(items[1].choice?.prompt,'算式结果？')
  assert.equal(items[1].answer,'A')
  assert.deepEqual(items[2].choice?.options,['Spring','Winter','Autumn','Summer'])
})
