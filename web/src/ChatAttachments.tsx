import { X } from 'lucide-react'
import { images as limits } from '../../verafolio/chat.json'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLanguage } from './language'
import { encode } from './syncVault'
import { ZoomView } from './ZoomView'
import './reader.css'
import './ChatAttachments.css'

export type Attachment = { name: string; url: string }
type Item = Attachment | { file: File }
type Issue = 'count' | 'size' | 'format' | 'dimensions' | 'invalid'
type Draft = { items: Item[]; issue: Issue | null }
const empty: Draft = { items: [], issue: null }
const MiB = 1024 * 1024
const localImage = /^data:image\/(?:jpeg|png|webp);base64,/

function bytes(item: Item) {
  if ('file' in item) return item.file.size
  const { url } = item
  return (url.length - url.indexOf(',') - 1) * 3 / 4 - (url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0)
}

async function readImage(file: File): Promise<Attachment | Issue> {
  try {
    const data = await encode(file)
    const header = atob(data.slice(0, 16))
    const type = header.startsWith('\xff\xd8\xff') ? 'image/jpeg'
      : header.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png'
      : header.startsWith('RIFF') && header.slice(8) === 'WEBP' ? 'image/webp' : null
    if (type !== file.type) return 'invalid'
    const url = 'data:' + type + ';base64,' + data
    const image = new Image()
    const loaded = await new Promise<boolean>(resolve => {
      image.onload = () => resolve(true)
      image.onerror = () => resolve(false)
      image.src = url
    })
    if (!loaded) return 'invalid'
    const { naturalWidth: width, naturalHeight: height } = image
    if (Math.max(width, height) > 8192 || width * height > 24_000_000) return 'dimensions'
    await image.decode()
    return { name: file.name || 'image.' + type.slice(6), url }
  } catch (error) {
    if (error instanceof DOMException) return 'invalid'
    throw error
  }
}

export function useChatAttachments() {
  const { t } = useLanguage()
  const [{ items, issue }, setDraft] = useState(empty)
  const attachments = useMemo(() => items.filter(item => 'url' in item), [items])
  const next = items.find(item => 'file' in item)

  // Decode one at a time. A cleared draft no longer owns the queued file.
  useEffect(() => {
    if (!next) return
    void readImage(next.file).then(result => setDraft(current => {
      if (!current.items.includes(next)) return current
      if (typeof result === 'string') return { items: current.items.filter(item => item !== next), issue: result }
      return { ...current, items: current.items.map(item => item === next ? result : item) }
    }))
  }, [next])

  const add = useCallback((files: File[]) => {
    if (!files.length) return
    setDraft(current => {
      if (current.items.length + files.length > limits.count) return { ...current, issue: 'count' }
      if (files.some(file => !/^image\/(?:jpeg|png|webp)$/.test(file.type))) return { ...current, issue: 'format' }
      const items = [...current.items, ...files.map(file => ({ file }))]
      if (files.some(file => file.size > limits.singleMiB * MiB) || items.reduce((sum, item) => sum + bytes(item), 0) > limits.totalMiB * MiB)
        return { ...current, issue: 'size' }
      return { items, issue: null }
    })
  }, [])
  const clear = useCallback(() => setDraft(empty), [])
  const restore = useCallback((items: Attachment[]) => {
    setDraft(current => {
      if (current.items.length) return current
      if (!items.every(image => localImage.test(image.url))) return { ...empty, issue: 'invalid' }
      return { items, issue: null }
    })
  }, [])
  const error = issue && {
    count: t(`每条消息最多添加 ${limits.count} 张图片。`, `Attach up to ${limits.count} images per message.`),
    size: t(`每张图片最多 ${limits.singleMiB} MiB，合计最多 ${limits.totalMiB} MiB。`,
      `Use up to ${limits.singleMiB} MiB per image and ${limits.totalMiB} MiB in total.`),
    format: t('请选择 JPEG、PNG 或 WebP 图片。', 'Choose a JPEG, PNG or WebP image.'),
    dimensions: t('图片长边不能超过 8192 像素，总像素不能超过 2400 万。', 'Images must be at most 8192 px per side and 24 megapixels.'),
    invalid: t('无法读取图片，请检查文件内容与格式。', 'Could not read the image. Check its contents and format.'),
  }[issue]
  const preview = (items.length > 0 || error) ? <div className="vf-chat-files">
    <span>{t('图片', 'Images')} {items.length}/{limits.count} · {t('剩余', 'Remaining')} {Math.floor((limits.totalMiB -
      items.reduce((sum, item) => sum + bytes(item), 0) / MiB) * 10) / 10} MiB</span>
    <ChatImages attachments={attachments} remove={target =>
      setDraft(current => ({ items: current.items.filter(item => item !== target), issue: null }))} />
    {next && <span role="status">{t('正在读取图片…', 'Reading images…')}</span>}
    {error && <span role="alert">{error}</span>}
  </div> : null
  return { attachments, pending: Boolean(next), error, add, clear, restore, preview }
}

export function ChatImages({ attachments, remove }: { attachments: Attachment[]; remove?: (image: Attachment) => void }) {
  const { t } = useLanguage()
  const [selected, setSelected] = useState<Attachment>()
  const dialog = useRef<HTMLDialogElement>(null)
  const images = attachments.filter(image => localImage.test(image.url))
  const active = selected && images.includes(selected) ? selected : undefined
  useEffect(() => { if (active) dialog.current!.showModal() }, [active])
  if (!images.length) return null
  return <div className="vf-chat-images" role="group" aria-label={t('图片附件', 'Image attachments')}>
    {images.map((image, i) => <div key={i}>
      <button className="vf-image-open" type="button" aria-haspopup="dialog" title={image.name}
        aria-label={t('查看图片 ', 'View image ') + image.name} onClick={() => setSelected(image)}>
        <img src={image.url} alt={image.name} loading="lazy" />
      </button>
      {remove && <button type="button" className="vf-image-remove" onClick={() => remove(image)}
        aria-label={t('移除图片 ', 'Remove image ') + image.name}><X aria-hidden /></button>}
    </div>)}
    {active && createPortal(<dialog ref={dialog} className="pdf-zoom" aria-label={active.name}
      onClose={() => setSelected(undefined)}>
      <div className="flex items-center justify-between gap-2">
        <strong>{active.name}</strong>
        <button type="button" onClick={() => dialog.current!.close()}>{t('关闭', 'Close')}</button>
      </div>
      <ZoomView><img draggable={false} className="w-full" src={active.url} alt={active.name} /></ZoomView>
    </dialog>, document.body)}
  </div>
}
