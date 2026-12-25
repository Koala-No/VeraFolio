import { unzipSync, type Unzipped } from 'fflate'
import { digest } from './syncVault'
import { textUnits } from './markdown'
import { studyText } from './textFile'

type Stage = (name: 'parsing' | 'extracting') => Promise<void>
type Figure = { hash: string; data_url: string }
type Unit = { text: string; label: string; figures: Figure[] }
type Bytes = Uint8Array<ArrayBuffer>

const utf8 = new TextDecoder('utf-8', { fatal: true })
const invalid = '文件内容不完整，请重新导出后重试。'

function xml(data: Bytes) {
  const source = utf8.decode(data)
  if (/<!ENTITY/i.test(source)) throw new Error(invalid)
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error(invalid)
  return doc
}

function attr(element: Element, name: string) {
  const value = element.getAttribute(name)
  if (!value) throw new Error(invalid)
  return value
}

function resolvePart(path: string, target: string) {
  const url = new URL(target, 'https://archive.invalid/' + path)
  if (url.origin !== 'https://archive.invalid') throw new Error(invalid)
  return decodeURIComponent(url.pathname.slice(1))
}

export class Archive {
  files: Unzipped

  constructor(data: Bytes) {
    let expanded = 0
    const names = new Set<string>()
    if (data[0] !== 80 || data[1] !== 75) throw new Error(invalid)
    this.files = unzipSync(data, { filter: ({ name, originalSize }) => {
      expanded += originalSize
      if (expanded > 256 * 1024 ** 2) throw new Error('文件解压后超过 256 MB，请分卷导入。')
      if (names.has(name) || name === '__proto__') throw new Error(invalid)
      names.add(name)
      return true
    } })
  }

  read(path: string) {
    if (!Object.hasOwn(this.files, path)) throw new Error(invalid)
    return this.files[path]
  }

  relationships(path: string) {
    const links = new Map<string, string>()
    const rels = path.replace(/[^/]+$/, '_rels/$&.rels')
    if (Object.hasOwn(this.files, rels)) {
      for (const el of xml(this.read(rels)).querySelectorAll('Relationship')) {
        if (el.getAttribute('TargetMode') !== 'External')
          links.set(attr(el, 'Id'), resolvePart(path, attr(el, 'Target')))
      }
    }
    return (id: string) => {
      const target = links.get(id)
      if (!target) throw new Error(invalid)
      return target
    }
  }
}

async function figure(data: Bytes, type: string) {
  const blob = new Blob([data], { type })
  const bitmap = await createImageBitmap(blob)
  bitmap.close()
  const hash = await digest(data)
  const data_url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return { hash, data_url }
}

function imageType(name: string) {
  const extension = name.split('.').at(-1)!.toLowerCase()
  if (!['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(extension))
    throw new Error('请将插图转为 PNG 或 JPEG 后重试。')
  return 'image/' + (extension === 'jpg' ? 'jpeg' : extension)
}

function word(archive: Archive) {
  const path = 'word/document.xml'
  const body = xml(archive.read(path)).querySelector(':root:is(document) > body')
  if (!body) throw new Error(invalid)
  const target = archive.relationships(path)
  const pages = [{ text: '', images: new Set<string>() }]
  for (const el of body.querySelectorAll('p, t, tab, br, pageBreakBefore, lastRenderedPageBreak, blip, imagedata')) {
    const unit = pages.at(-1)!
    switch (el.localName) {
      case 'p': unit.text += '\n'; break
      case 't': unit.text += el.textContent; break
      case 'tab': unit.text += '\t'; break
      case 'br':
        if (el.getAttribute('w:type') !== 'page') { unit.text += '\n'; break }
        pages.push({ text: '', images: new Set() })
        break
      case 'pageBreakBefore':
      case 'lastRenderedPageBreak':
        if (unit.text.trim() || unit.images.size) pages.push({ text: '', images: new Set() })
        break
      case 'blip':
        if (el.hasAttribute('r:embed')) unit.images.add(target(attr(el, 'r:embed')))
        break
      case 'imagedata': unit.images.add(target(attr(el, 'r:id'))); break
    }
  }
  return pages.map((p, i) => ({ ...p, text: p.text.trim(), label: 'Page ' + (i + 1) }))
}

function slides(archive: Archive) {
  const path = 'ppt/presentation.xml'
  const target = archive.relationships(path)
  const slides = xml(archive.read(path)).querySelectorAll('sldIdLst > sldId')
  return Array.from(slides, (slide, i) => {
    const part = target(attr(slide, 'r:id'))
    const doc = xml(archive.read(part))
    if (doc.documentElement.localName !== 'sld') throw new Error(invalid)
    const text = Array.from(doc.querySelectorAll('p'), p =>
      Array.from(p.querySelectorAll('t'), run => run.textContent).join('')).join('\n').trim()
    const images = new Set<string>()
    const pictures = [...doc.querySelectorAll('blip')].filter(el => el.hasAttribute('r:embed'))
    if (pictures.length) {
      const media = archive.relationships(part)
      for (const picture of pictures) images.add(media(attr(picture, 'r:embed')))
    }
    return { text, images, label: 'Slide ' + (i + 1) }
  })
}

function sheets(archive: Archive): Unit[] {
  const path = 'xl/workbook.xml'
  const target = archive.relationships(path)
  const strings = 'xl/sharedStrings.xml'
  const shared = Object.hasOwn(archive.files, strings)
    ? Array.from(xml(archive.read(strings)).querySelectorAll('si'), el => el.textContent) : []
  return Array.from(xml(archive.read(path)).querySelectorAll('sheets > sheet'), sheet => {
    const doc = xml(archive.read(target(attr(sheet, 'r:id'))))
    if (doc.documentElement.localName !== 'worksheet') throw new Error(invalid)
    const rows = Array.from(doc.querySelectorAll('sheetData > row'), row =>
      Array.from(row.querySelectorAll('c'), cell => {
        const value = cell.querySelector('v, is')
        if (!value) return ''
        const type = cell.getAttribute('t')
        if (type === 'b') return value.textContent === '1' ? 'True' : 'False'
        if (type !== 's') return value.textContent
        const text = shared[Number(value.textContent)]
        if (text === undefined) throw new Error(invalid)
        return text
      }).filter(Boolean).join('\t'))
    return { label: 'Sheet ' + attr(sheet, 'name'), text: rows.filter(Boolean).join('\n'), figures: [] }
  })
}

function chapters(archive: Archive): Unit[] {
  const container = xml(archive.read('META-INF/container.xml'))
  const root = container.querySelector('rootfile')
  if (!root) throw new Error(invalid)
  const path = attr(root, 'full-path')
  const book = xml(archive.read(path))
  const manifest = new Map(Array.from(book.querySelectorAll('manifest > item'),
    item => [attr(item, 'id'), attr(item, 'href')]))
  return Array.from(book.querySelectorAll('spine > itemref'), (ref, i) => {
    const href = manifest.get(attr(ref, 'idref'))
    if (!href) throw new Error(invalid)
    const body = xml(archive.read(resolvePart(path, href))).querySelector('body')
    if (!body) throw new Error(invalid)
    const text = body.children.length
      ? Array.from(body.children, el => el.textContent.trim().replace(/\s+/g, ' ')).join('\n')
      : body.textContent
    return { label: 'Chapter ' + (i + 1), text: text.trim(), figures: [] }
  })
}

function mindmap(data: Bytes, extension: string) {
  let roots: unknown[]
  if (extension === 'xmind') {
    const archive = new Archive(data)
    if (Object.hasOwn(archive.files, 'content.json')) {
      const sheets: unknown = JSON.parse(utf8.decode(archive.read('content.json')))
      if (!Array.isArray(sheets)) throw new Error(invalid)
      roots = sheets.map(sheet => sheet.rootTopic)
    } else roots = [...xml(archive.read('content.xml')).querySelectorAll('sheet > topic')]
  } else roots = [...xml(data).querySelectorAll(extension === 'mm' ? 'map > node' : 'opml > body > outline')]

  const units: Unit[] = []
  const stack = roots.reverse().map(node => ({ node, prefix: '' }))
  while (stack.length) {
    const { node, prefix } = stack.pop()!
    let title: unknown
    const children: unknown[] = []
    if (node instanceof Element) {
      if (node.localName === 'topic') {
        title = node.querySelector(':scope > title')?.textContent
        children.push(...node.querySelectorAll(':scope > children > topics > topic'))
      } else {
        title = node.localName === 'node' ? node.getAttribute('TEXT')
          : node.getAttribute('text') ?? node.getAttribute('title')
        children.push(...node.querySelectorAll(':scope > ' + node.localName))
      }
    } else {
      if (!node || typeof node !== 'object' || !('title' in node)) throw new Error(invalid)
      title = node.title
      if ('children' in node) {
        if (!node.children || typeof node.children !== 'object') throw new Error(invalid)
        for (const group of Object.values(node.children)) {
          if (!Array.isArray(group)) throw new Error(invalid)
          children.push(...group)
        }
      }
    }
    if (typeof title !== 'string' || !title.trim()) throw new Error('请为思维导图节点填写标题后重试。')
    const text = prefix + title.trim().replace(/\s+/g, ' ')
    units.push({ label: 'Node ' + (units.length + 1), text, figures: [] })
    for (const child of children.reverse()) stack.push({ node: child, prefix: text + ' / ' })
  }
  return units
}

type PdfImage = { width: number; height: number; bitmap?: ImageBitmap; data: Bytes }

async function pdfTask(data: Bytes) {
  const { getDocument, GlobalWorkerOptions, OPS } = await import('pdfjs-dist')
  GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  const base = new URL(import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : import.meta.env.BASE_URL + 'pdfjs/', document.baseURI).href
  const task = getDocument({ data, stopAtErrors: true, isOffscreenCanvasSupported: true,
    cMapUrl: base + 'cmaps/', standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/' })
  return { task, OPS }
}

export async function pagePreview(data: Bytes, number: number) {
  const { task } = await pdfTask(data)
  try {
    const page = await (await task.promise).getPage(number)
    const viewport = page.getViewport({scale:1})
    const { width, height } = viewport
    if (width * height > 1_500_000 || Math.max(width,height) > 4000) return
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    await page.render({canvas, viewport}).promise
    const png = canvas.toDataURL()
    if (png.length <= 1_333_350) return png
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return undefined // A failed optional preview leaves the indexed text readable.
  } finally {
    await task.destroy()
  }
}

async function* pdfImages(page: import('pdfjs-dist').PDFPageProxy, OPS: typeof import('pdfjs-dist').OPS) {
  let matrix = new DOMMatrix(page.getViewport({ scale: 1 }).transform)
  const stack: DOMMatrix[] = []
  const { fnArray, argsArray } = await page.getOperatorList()
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i]
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push(matrix)
      if (op === OPS.paintFormXObjectBegin && args[0]) matrix = matrix.multiply(new DOMMatrix(args[0]))
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) {
      matrix = stack.pop()!
    } else if (op === OPS.transform) matrix = matrix.multiply(new DOMMatrix(args))
    let image: PdfImage
    if (op === OPS.paintImageXObject || op === OPS.paintImageXObjectRepeat) {
      const id = argsArray[i][0]
      const pool = id.startsWith('g_') ? page.commonObjs : page.objs
      image = await new Promise<PdfImage>((resolve, reject) => pool.get(id, resolve, reject))
    } else if (op === OPS.paintInlineImageXObject) image = argsArray[i][0]
    else continue
    if (!image) throw new Error(invalid)
    const { width, height, bitmap } = image
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')!
    if (bitmap) ctx.drawImage(bitmap, 0, 0)
    else ctx.putImageData(new ImageData(new Uint8ClampedArray(image.data), width, height), 0, 0)
    const png = await canvas.convertToBlob()
    const extracted = await figure(new Uint8Array(await png.arrayBuffer()), png.type)
    const placement = op === OPS.paintImageXObjectRepeat
      ? matrix.multiply(new DOMMatrix([args[1], 0, 0, args[2], args[3][0], args[3][1]]))
      : matrix
    yield { extracted, placement }
  }
}

export async function pdfCrop(data: Bytes, number: number, hash: string) {
  const { task, OPS } = await pdfTask(data)
  try {
    const page = await (await task.promise).getPage(number)
    const { width, height } = page.getViewport({ scale: 1 })
    for await (const { extracted, placement } of pdfImages(page, OPS)) {
      if (hash !== extracted.hash) continue
      const xs = [], ys = []
      for (const x of [0, 1]) for (const y of [0, 1]) {
        const point = placement.transformPoint({ x, y })
        xs.push(point.x / width)
        ys.push(point.y / height)
      }
      const box = [Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys)),
        Math.min(1, Math.max(...xs)), Math.min(1, Math.max(...ys))]
      const [left, top, right, bottom] = box
      if (left >= right || top >= bottom) throw new Error(invalid)
      if (!left && !top && right === 1 && bottom === 1) return { box: null, src: extracted.data_url }
      const w = (right - left) * width, h = (bottom - top) * height
      const scale = Math.min(4096 / Math.max(w,h), 2048 / Math.min(w,h))
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(w * scale)
      canvas.height = Math.ceil(h * scale)
      const viewport = page.getViewport({ scale, offsetX: -left * width * scale, offsetY: -top * height * scale })
      await page.render({ canvas, viewport }).promise
      return { box, src: canvas.toDataURL() }
    }
    throw new Error(invalid)
  } finally {
    await task.destroy()
  }
}

async function pdf(data: Bytes, stage: Stage) {
  const { task, OPS } = await pdfTask(data)
  const units: Unit[] = []
  try {
    const document = await task.promise
    const outline = await document.getOutline()
    const headings = new Map<number,string>()
    async function index(items: typeof outline, prefix: string) {
      for (const item of items) {
        const title = (prefix + item.title.trim().slice(0,100)).slice(-320)
        const destination = typeof item.dest === 'string' ? await document.getDestination(item.dest) : item.dest
        if (destination?.length) {
          const ref = destination[0]
          const page = Number.isInteger(ref) ? ref : await document.getPageIndex(ref)
          headings.set(page + 1, title)
        }
        await index(item.items, title + ' / ')
      }
    }
    if (outline) await index(outline, '')
    let title = ''
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n)
      const { items } = await page.getTextContent()
      const text = items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('')
      if (headings.has(n)) title = headings.get(n)!
      units.push({ text: text.trim(), label: 'Page ' + n + (title ? ' · ' + title : ''), figures: [] })
    }
    await stage('extracting')
    for (const [index, unit] of units.entries()) {
      const page = await document.getPage(index + 1)
      for await (const { extracted } of pdfImages(page, OPS)) {
        if (!unit.figures.some(f => f.hash === extracted.hash)) unit.figures.push(extracted)
      }
      page.cleanup()
    }
    return units
  } finally {
    await task.destroy()
  }
}

type ParsedDocument = { units: Unit[]; topics: string[] }
type Adapter = (data: Bytes, name: string, stage: Stage) => Promise<ParsedDocument>

const textDocument: Adapter = async (data, name, stage) => {
  const source = studyText(data, name).replace(/\r(?!\n)/g, '\n')
  const units = textUnits(source, name)
  await stage('extracting')
  return { units, topics: [] }
}

const outlineDocument: Adapter = async (data, name, stage) => {
  const units = mindmap(data, extensionOf(name))
  await stage('extracting')
  return { units, topics: [...new Set(units.map(unit => unit.text))] }
}

const imageDocument: Adapter = async (data, name, stage) => {
  await stage('extracting')
  const image = await figure(data, imageType(extensionOf(name)))
  return { units: [{ label: 'Page 1', text: '', figures: [image] }], topics: [] }
}

const officeDocument: Adapter = async (data, name, stage) => {
  const archive = new Archive(data)
  const pages = extensionOf(name) === 'docx' ? word(archive) : slides(archive)
  await stage('extracting')
  const units: Unit[] = []
  for (const { label, text, images } of pages) {
    const figures = []
    for (const image of images) figures.push(await figure(archive.read(image), imageType(image)))
    units.push({ text, label, figures })
  }
  return { units, topics: [] }
}

function archived(read: (archive: Archive) => Unit[]): Adapter {
  return async (data, _, stage) => {
    const units = read(new Archive(data))
    await stage('extracting')
    return { units, topics: [] }
  }
}

function extensionOf(name: string) {
  return name.split('.').at(-1)!.toLowerCase()
}

const adapters: Record<string, Adapter> = {
  md: textDocument, txt: textDocument,
  xmind: outlineDocument, mm: outlineDocument, opml: outlineDocument,
  png: imageDocument, jpg: imageDocument, jpeg: imageDocument, webp: imageDocument,
  docx: officeDocument, pptx: officeDocument,
  xlsx: archived(sheets), epub: archived(chapters),
  pdf: async (data, _, stage) => ({ units: await pdf(data, stage), topics: [] }),
}

export async function parseDocument(file: File, stage: Stage): Promise<ParsedDocument> {
  const extension = extensionOf(file.name)
  if (!Object.hasOwn(adapters, extension)) throw new Error('不支持此文件格式，请检查文件扩展名。')
  const data = new Uint8Array(await file.arrayBuffer())
  await stage('parsing')
  const result = await adapters[extension](data, file.name, stage)
  if (!result.units.length) throw new Error(invalid)
  return result
}
