import { parse, YAMLParseError } from 'yaml'
import { isQuestionFile, questionPage } from '../markdown.ts'
import { studyText, StudyTextError } from '../textFile.ts'
import { sevenChoices, sevenKey } from './choiceGroups.ts'

type Files = Map<string, File>
export type BankItem = NonNullable<Awaited<ReturnType<typeof item>>>
export type Position = {index:number} & (
  {subject:string; module?:string; folder?:never} | {folder:string; subject?:never; module?:never}
)
export type LocalBank = {
  items: (BankItem & {id:string})[]; skipped: string[]; images: Record<string, string>
  cursor: Position
}
class InvalidCard extends Error {}

function images(path: string, text: string, files: Files) {
  const assets: string[] = []
  let references = 0
  for (const [, ref, wiki] of text.matchAll(/!\[[^\]]*\]\(([^)]+)\)|!\[\[([^|\]]+)(?:\|.*?)?\]\]/g)) {
    references++
    const relative = (ref ?? wiki).replaceAll('\\', '/')
    if (/^[a-z]+:|^\/|[\0]/i.test(relative)) continue
    const key = decodeURI(new URL(relative, 'file:///' + path).pathname.slice(1))
    const asset = files.has(key) ? key : path.split('/')[0] + '/' + relative
    if (files.has(asset) && /\.(png|jpe?g|gif|webp|bmp)$/i.test(asset)) assets.push(asset)
  }
  return {assets, missingImages: references - assets.length}
}

function plainQuestion(text: string) {
  const stem = /^## (?:题目|题干)$/m.test(text) ? text : '## 题目\n' + text.trimStart().replace(/^# [^\n]*/, '')
  return /^## 选项$/m.test(stem) ? stem : stem.replace(/^(?:[-+*][ \t]+)?(?:\*\*)?A(?:\*\*)?[.、．:：)）]/m,'## 选项\n$&')
}

const headings = new Map(Object.entries({
  question:'题目', stem:'题干', options:'选项', choices:'选项', answer:'答案', 'answer key':'答案',
  solution:'解析', explanation:'解析', 解答:'解析', passage:'材料', material:'材料', 备选项:'选项',
}))

function sectionsOf(text: string) {
  return text.replace(/^ {0,3}(#{1,6}[ \t]*)?(?:\*\*)?(题目|题干|选项|备选项|材料|作答要求|(?:参考|官方)?答案|解析|解答|question|stem|options|choices|answer(?: key)?|solution|explanation|passage|material)(?:\*\*)?[ \t]*([：:][ \t]*|$)/gim,
    (line, heading, label: string, colon) => {
      if (!heading && !colon && line === label) return line
      return '## ' + (headings.get(label.toLowerCase()) ?? label) + (colon ? '\n' : '')
    })
}

export async function detectCards(files: File[], subject: string) {
  if (!files.length || files.some(file => !/\.(md|txt)$/i.test(file.name)) ||
    files.reduce((size, file) => size + file.size, 0) > 32 * 1024 ** 2) return
  const cards: BankItem[] = []
  for (const file of files) {
    try {
      const card = await item(file.name, file, new Map(), subject, true)
      if (!card?.stem) return
      cards.push(card)
    } catch {
      // Let normal document import report malformed or unreadable files.
      return
    }
  }
  return cards
}

async function item(path: string, file: File, files: Files, defaultSubject: string, detecting = false) {
  const source = studyText(new Uint8Array(await file.arrayBuffer()), path).replace(/\r\n?/g, '\n')
  const parts = /^---\n([\s\S]+?)\n---\n([\s\S]*)$/.exec(source)
  if (!parts && source.startsWith('---\n')) throw new InvalidCard('Broken frontmatter')
  const original = parts?.[2] ?? source
  const raw = sectionsOf(original)
  const explicit = isQuestionFile(source)
  const prompts = raw.match(/^## (?:题目|题干)$/gm)?.length ?? 0
  const labelled = /^## (?:选项|(?:参考|官方)?答案)$/m.test(raw)
  if (detecting && (prompts > 1 || (!explicit && (!prompts || !labelled)))) return null
  if (!explicit && !prompts && !labelled && !/(?:^|[-/])q\d+\.(?:md|txt)$/i.test(path)) return null
  const meta = parts ? parse(parts[1], { schema: 'failsafe', maxAliasCount: 0 }) : {}
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new InvalidCard('Invalid metadata')
  const subject = meta.科目 ?? meta.subject ?? defaultSubject
  if (typeof subject !== 'string' || !subject.trim()) throw new InvalidCard('Missing subject')
  const body = !prompts && /<details\b/i.test(original) ? original
    : /^## 材料$/m.test(raw) ? raw : plainQuestion(raw)
  const links = [...body.matchAll(/(?<!!)\[\[([^|\]]+)(?:\|.*?)?\]\]/g)].map(m => m[1])
  let material = '', solution = '', stem = '', answer = ''
  let choice: {prompt: string; options: string[]} | undefined
  if (meta.doc_type === '题目' || /^## (?:题目|题干)$/m.test(body)) {
    const sections = [...body.matchAll(/^## (.+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)]
    const content = (name: RegExp) => sections.filter(m => name.test(m[1])).map(m => m[2].trim()).join('\n')
    const first = sections.findIndex(m => /^(题目|题干|选项|作答要求|(?:参考|官方)?答案|解析|出处)$/.test(m[1]))
    if (first > 0) material = sections.slice(0,first).map(m => m[2].trim()).join('\n')
    const page = questionPage(body.trimStart())
    const prompt = content(/^(题目|题干)$/) || (first === 0 && sections[0][1] === '选项' ? page.prompt : '')
    if (prompt) stem = [prompt, content(/^(选项|作答要求)$/)].filter(Boolean).join('\n')
    answer = content(/^(参考|官方)?答案$/)
    solution = content(/^解析$/)
    if (prompt && !/多选|多项/.test(meta.模块 + meta.题型) && /^[A-D]?$/.test(answer)) {
      if (page.options.length === 4) choice = {prompt, options: page.options}
    }
  } else {
    stem = body.split('\n---')[0].replace(/^# .+\n|^\*\*关联材料\*\*.*$/gm, '')
      .replace(/<details[^>]*>\s*<summary>(.*?)<\/summary>([\s\S]*?)<\/details>/gi, (_, label, text) => {
        if (/材料/.test(label)) material += text.trim()
        if (/答案|解析/.test(label)) solution += text.trim()
        return ''
      }).trim()
    answer = solution.match(/\*\*答案\*\*[：:]\s*(.+)/)?.[1]?.trim() || String(meta.答案 ?? '')
  }
  const {assets, missingImages} = images(path, stem + material, files)
  const suspended = !answer || !stem || missingImages > 0 || (meta.doc_type === '题目' && !meta.模块) ||
    meta.原始校验 === '待核' || !!meta.待核项?.length ||
    /待核|疑点|NO_ANSWER|STEM_MISSING|MODULE_UNRESOLVED|SOLUTION_MISALIGNED/.test(
      source.replace(/^待核项?:\s*(?:\[\]|false|否)[ \t]*$/gm, ''))
  const numbers = sevenChoices(body)
  const seven = numbers && {numbers, keys: suspended ? numbers.map(() => '') : sevenKey(body, numbers, parts?.[1]),
    paper: JSON.stringify([path.slice(0,path.lastIndexOf('/')+1),meta.paper_id,meta.年份,meta.试卷,meta.卷别])}
  return { path, subject: subject.trim(), module: String(meta.模块 ?? meta.module ?? '未分类'), stem, answer, solution, material, seven, choice,
    links, assets, missingImages, verification_status: 'unverified' as const, suspended }
}

export function quizSource(card: BankItem) {
  if (!card.choice || card.suspended || card.seven || !/^[A-D]$/.test(card.answer) || card.assets.length) return
  const options = card.choice.options.map((option, i) => 'ABCD'[i] + '. ' + option)
  const text = ['---', 'doc_type: 题目', '---', '## 题目', card.material, card.choice.prompt,
    '## 选项', ...options, '## 参考答案', card.answer, '## 解析', card.solution].join('\n')
  const question = questionPage(text)
  if (question.valid && question.answer === card.answer) return text
}

export async function importBank(files: Files, report?: (count:number,total:number) => void, defaultSubject = '未分类') {
  const questions = [...files].filter(([path]) => /\.(?:md|txt)$/i.test(path) && !/[:\\\0]/.test(path) &&
    path.split('/').every(part => part && !part.startsWith('.') && part !== '__MACOSX'))
  questions.sort(([a],[b]) => a < b ? -1 : 1)
  const items: BankItem[] = []
  const skipped: string[] = []
  report?.(0,questions.length)
  for (let i = 0; i < questions.length; i += 32) {
    const batch = await Promise.allSettled(questions.slice(i, i + 32).map(([path,file]) => item(path,file,files,defaultSubject)))
    batch.forEach((result,j) => {
      if (result.status === 'fulfilled') {
        if (result.value) items.push(result.value)
      } else if (result.reason instanceof InvalidCard || result.reason instanceof StudyTextError || result.reason instanceof YAMLParseError ||
          result.reason instanceof URIError || result.reason instanceof DOMException) skipped.push(questions[i+j][0])
      else throw result.reason
    })
    report?.(i + batch.length,questions.length)
  }
  if (!items.length) throw new Error('No question cards')
  const groups = new Map<string, BankItem[]>()
  const grouped = items.filter(q => {
    if (!q.seven) return true
    const { paper, numbers } = q.seven
    const group = JSON.stringify([paper, q.subject, q.module, numbers, q.material || q.stem])
    const cards = groups.get(group)
    if (!cards) {
      groups.set(group,[q])
      return true
    }
    cards.push(q)
    return false
  })
  for (const cards of groups.values()) {
    const first = cards[0]
    const seven = first.seven!
    const keys = seven.numbers.map((_,i) => {
      const candidates = new Set(cards.map(q => q.seven!.keys[i]).filter(Boolean))
      return candidates.size === 1 ? [...candidates][0] : ''
    })
    seven.keys = keys.map(key => keys.indexOf(key) === keys.lastIndexOf(key) ? key : '')
    first.suspended = !seven.keys.some(Boolean)
    first.stem = [...new Set(cards.map(q => q.stem))].join('\n\n')
    first.assets = [...new Set(cards.flatMap(q => q.assets))]
  }
  return {items:grouped,skipped}
}
