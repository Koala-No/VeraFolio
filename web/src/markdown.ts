export const heading = /^ {0,3}#{1,6}[ \t]+(\S[^\r\n]*)/
export const markdown = /\.md$/i
const header = /^\uFEFF?---[ \t]*\r?\n(?=[^\r\n]+:)[\s\S]+?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)\s*/

export function markdownBody(text: string) {
  return text.replace(header, '')
}

export function isQuestionFile(text: string) {
  const metadata = header.exec(text)
  return !!metadata && /^(?:doc_type:[ \t]*["']?(?:题目|question)["']?[ \t]*$|question_id:[ \t]*\S)/im.test(metadata[0])
}

// A single source may include a reference key, never part of the question sent to the tutor.
export function questionPage(text: string) {
  const body = markdownBody(text)
  const solution = /^ {0,3}(?:#{1,6}[ \t]*(?:参考答案|官方答案|答案|解析|解答|answer(?: key)?|solution|explanation)(?=[ \t：:]|\r?$)|<details\b|(?:\*\*)?(?:(?:参考|官方)?答案|解析|解答|answer(?: key)?|solution|explanation)(?:\*\*)?[ \t]*[：:])/im.exec(body)
  const passage = body.slice(0, solution?.index).trimEnd()
  const parts = passage.replace(/^# [^\r\n]*\r?\n/, '').replace(/^#{2,6}[ \t]+(?:题目|题干|question)[ \t]*\r?$/im, '')
    .split(/^#{1,6}[ \t]+(?:选项|备选项|choices|options)[ \t]*\r?$/im)
  const prompt = parts[0].trim()
  const options: string[] = []
  if (parts.length === 2) {
    for (const line of parts[1].trim().replace(/^[ \t]*(?:[-*+][ \t]+)?/gm, '')
      .split(/\r?\n|[ \t]+(?=(?:\*\*)?[B-D](?:\*\*)?[.、．:：)）])/)) {
      const choice = /^(?:\*\*)?([A-D])(?:\*\*)?[.、．:：)）](?:\*\*)?[ \t]*(.+)$/.exec(line)
      if (!line.trim()) continue
      if (!choice || choice[1] !== 'ABCD'[options.length]) { options.length = 0; break }
      options.push(choice[2].trim())
    }
  }
  const withheld = body.slice(passage.length).trimStart()
  const keyLabel = /^ {0,3}(?:#{1,6}[ \t]+)?(?:\*\*)?(?:(?:参考|官方)?答案|answer(?: key)?)(?:\*\*)?[ \t]*[：:]?\s*/i
  const reference = withheld.replace(keyLabel, '').replace(/<\/?(?:details|summary)\b[^>]*>/gi, '').trim()
  const answer = keyLabel.test(withheld) ? /^(?:\*\*)?([A-D])(?:\*\*)?[ \t]*(?:\r?\n|$)/i.exec(reference)?.[1].toUpperCase() : undefined
  const suspended = /^(?:原始校验:[ \t]*["']?待核|待核项:(?![ \t]*(?:\[\]|false|否)[ \t]*\r?$))/im.test(header.exec(text)?.[0] ?? '')
  const valid = !!prompt && options.length === 4 && new Set(options).size === 4 && !!answer &&
    !passage.includes('![') && !suspended
  return { passage, prompt, options, answer, valid, reference, suspended }
}

export function codeFence(line: string, open: string) {
  const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line)
  if (!marker) return open
  if (!open) return marker[1]
  return marker[1].startsWith(open) && !marker[2].trim() ? '' : open
}

export function widgetBlocks(text: string) {
  const blocks = []
  let open = ''
  let opener: RegExpExecArray
  let cursor = 0
  // A widget example inside a longer code fence must stay literal.
  for (const line of text.matchAll(/^ {0,3}(?:`{3,}|~{3,}).*\r?$/gm)) {
    if (!open) opener = line
    open = codeFence(line[0], open)
    if (open) continue
    const { 0: header, index: start } = opener!
    const widget = /^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:(?:verafolio|openmind)-(\w+)|(mermaid|svg))[ \t]*\r?$/i.exec(header)
    if (!widget) continue
    blocks.push({ text: text.slice(cursor, start), start: cursor, kind: '' },
      { text: text.slice(start + header.length + 1, line.index), start, kind: (widget[1] || widget[2]).toLowerCase() })
    cursor = line.index + line[0].length
  }
  blocks.push({ text: text.slice(cursor), start: cursor, kind: '' })
  return blocks
}

export function textUnits(source: string, name: string) {
  const isMarkdown = markdown.test(name)
  if (isMarkdown && isQuestionFile(source)) return [{ text: source.trim(), label: 'Page 1', figures: [] }]
  const bodyStart = isMarkdown ? source.length - markdownBody(source).length : 0
  const units = []
  let start = 0
  let paragraph = 0
  let fence = ''
  let equation = ''
  const boundaries = isMarkdown ? /\f|\r?\n(?:[ \t]*\r?\n|(?= {0,3}#{1,6}[ \t]+\S))|$/g : /\f|\r?\n[ \t]*\r?\n|$/g
  for (const boundary of source.matchAll(boundaries)) {
    const previous = paragraph
    paragraph = boundary.index + boundary[0].length
    if (isMarkdown && boundary[0].endsWith('\n')) {
      const lines = source.slice(previous, boundary.index).split('\n')
      if (boundary.index < bodyStart) continue
      for (const line of lines) {
        if (equation) {
          if (line.trimEnd().endsWith(equation)) equation = ''
        } else if (!fence && /^(?:\$\$|\\\[)$/.test(line.trim())) {
          equation = line.trim() === '$$' ? '$$' : '\\]'
        } else fence = codeFence(line, fence)
      }
      if (fence || equation || lines.every(line => !line.trim() || heading.test(line))) continue
    }
    fence = ''
    equation = ''
    const text = source.slice(start, boundary.index).trim()
    if (text) units.push({ text, label: 'Page ' + (units.length + 1), figures: [] })
    start = paragraph
  }
  return units
}
