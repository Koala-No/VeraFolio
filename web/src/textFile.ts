export class StudyTextError extends Error {}

export function studyText(bytes: Uint8Array<ArrayBuffer>, name: string) {
  const markdown = /\.md$/i.test(name)
  const [a,b,c] = bytes
  const encodings = markdown || (a === 239 && b === 187 && c === 191) ? ['utf-8']
    : a === 255 && b === 254 ? ['utf-16le']
    : a === 254 && b === 255 ? ['utf-16be'] : ['utf-8', 'gb18030']
  for (const encoding of encodings) {
    let text: string
    try {
      text = new TextDecoder(encoding, { fatal:true }).decode(bytes)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      continue
    }
    if (!text.trim() || /[\0-\x08\x0b\x0e-\x1f\x7f-\x9f]|^%PDF-/.test(text)) break
    return text
  }
  throw new StudyTextError(markdown ? '请将 Markdown 文件另存为 UTF-8 后重试。' : '请提供有效的 TXT 纯文本，支持 UTF-8、带 BOM 的 UTF-16 和 GB18030。')
}
