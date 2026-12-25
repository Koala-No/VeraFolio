export const letters = 'ABCDEFG'

export function sevenChoices(text: string): string[] | undefined {
  const source = text.split(/^#{1,6}\s*(?:(?:参考|官方)?答案|解析|解答|answer(?: key)?|solution)/im, 1)[0]
  const labels = [...source.matchAll(/^[ \t]*(?:[-+*][ \t]+)?(?:\*\*)?[\[(（]?([A-Z])(?:\*\*)?[.\]）)、．:：]/gm)]
  if (labels.map(m => m[1]).join('') !== letters) return
  const markers = [...source.matchAll(/_{2,}\s*(\d{1,3})\s*_{2,}|[\[（(〔]\s*(\d{1,3})\s*[\]）)〕]/g)]
  const numbers = [...new Set(markers.map(m => m[1] || m[2]))]
  if (numbers.length === 5 && numbers.every((n,i) => Number(n) === Number(numbers[0]) + i)) return numbers
  const range = [...source.matchAll(/\b(\d{1,3})\s*[-~～–\u2014至]\s*(\d{1,3})\b/g)].find(m => Number(m[2])-Number(m[1]) === 4)
  if (range) return Array.from({length:5}, (_,i) => String(Number(range[1])+i))
  if (/七选五|7\s*选\s*5/.test(source)) return ['1','2','3','4','5']
}

export function sevenKey(text: string, numbers = sevenChoices(text), metadata = text) {
  const empty = ['', '', '', '', '']
  if (!numbers) return empty
  const body = text.split(/^#{1,6}[ \t]*(?:(?:参考|官方)?答案|answer(?: key)?)[ \t]*[：:]?/im)[1]
  if (!body) return empty
  const raw = body.split(/^#{1,6}[ \t]/m,1)[0].trim().replaceAll('**','').toUpperCase()
  const sequence = raw.replace(/[\s,，、;；]/g,'')
  if (/^[A-G]{5}$/.test(sequence) && new Set(sequence).size === 5) return [...sequence]
  if (/^[A-G]$/.test(sequence)) {
    const number = /^(?:题号|question_number):[ \t]*["']?(\d{1,3})/im.exec(metadata)?.[1] || /#q(\d{1,3})\b/i.exec(metadata)?.[1]
    return numbers.map(n => Number(n) === Number(number) ? sequence : '')
  }
  const keyed = [...raw.matchAll(/(\d{1,3})[.、:：)）\s]*([A-G])\b/g)]
  for (const [,number,answer] of keyed) {
    const index = numbers.indexOf(number)
    if (index < 0) continue
    if (empty[index] && empty[index] !== answer) return numbers.map(() => '')
    empty[index] = answer
  }
  return empty.map(key => empty.indexOf(key) === empty.lastIndexOf(key) ? key : '')
}
