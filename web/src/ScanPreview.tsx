import { fieldRadius } from './fieldRadius'
import { useEffect, useState } from 'react'
import { ScanText } from 'lucide-react'
import { useLanguage } from './language'
import { Figures, locator } from './Reading'
import { recognize } from './vision'
import { useMutation } from '@tanstack/react-query'
import { request, type SourceDocument } from './api'

export function ScanPreview({ doc, page, space, save }: {
  doc: SourceDocument; page: number; space: string; save: (suffix: string, method: string, body: object) => void
}) {
  const { t } = useLanguage()
  const suffix = '/' + doc.id + '/pages/' + page
  const path = '/' + space + '/documents' + suffix
  const hashes = doc.figure_hashes[page - 1]
  const citation = { document: doc.name, document_id: doc.id, page, label: doc.unit_labels[page - 1], figure_hashes: hashes }
  const [draft, setDraft] = useState<string>()
  const [failed, setFailed] = useState(false)
  const preview = useMutation({
    mutationFn: () => request<{ provider: string; model: string; token: string; images: string[] }>(
      path + '/vision/preview', 'POST'),
    networkMode: 'always', gcTime: 0,
  })
  const extract = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: (token: string) => request<string>(path + '/vision/extract', 'POST', { token, confirm: true }),
    onSuccess: text => { setDraft(text); setFailed(false) },
  })
  useEffect(() => {
    if (!hashes.length || draft !== undefined) return
    const controller = new AbortController()
    Promise.all(hashes.map(hash => request<string>(path + '/figures/' + hash)))
      .then(images => recognize(images, controller.signal)).then(text => {
      if (!controller.signal.aborted) setDraft(text)
    }, () => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [path, hashes, draft])
  return <form className="source-scan" onSubmit={event => {
    event.preventDefault()
    save(suffix, 'PUT', { text: draft })
  }}>
    {preview.data ? <section aria-label={t('图像外发预览', 'Image request preview')}>
      <strong>{preview.data.provider} · {preview.data.model}</strong>
      {preview.data.images.map((image, i) => <img key={i} className="w-full" alt={t('外发图片 ', 'Outgoing image ') + (i + 1)} src={image} />)}
      <p>{t('将发送以上完整图片及其元数据。识别结果会替换下方草稿。', 'Sends these full images including metadata. The result will replace the draft below.')}</p>
      <div className="source-actions">
        <button type="button" onClick={() => preview.reset()}>{t('取消外发', 'Cancel')}</button>
        <button type="button" className="primary" onClick={() => {
          extract.mutate(preview.data.token)
          preview.reset()
        }}>{t('授权并提取', 'Allow once and extract')}</button>
      </div>
    </section> : <>
      <Figures citation={citation} />
      {!!hashes.length && <button type="button" disabled={preview.isPending || extract.isPending}
        onClick={() => { extract.reset(); preview.mutate() }}>
        <ScanText aria-hidden />{extract.isPending ? t('正在提取…', 'Extracting…') : t('预览图像外发', 'Preview image request')}
      </button>}
    </>}
    {(preview.error || extract.error) && <p role="alert">{t('请检查主模型是否支持图像，或使用本机识别结果。', 'Check that the main model supports images or use local OCR.')}</p>}
    {!!hashes.length && <p role="status">{failed
      ? t('识别失败，请手动补录。', 'Recognition failed. Enter the text manually.')
      : draft === undefined ? t('正在本机识别中英文…', 'Recognizing Chinese and English locally…')
      : draft ? t('请核对文字与 LaTeX 公式，保存后才会索引。', 'Check the text and LaTeX before saving to the index.')
      : t('未识别到文字，请手动补录。', 'No text detected. Enter text manually.')}</p>}
    <label>{t('补录', 'Enter text for ') + locator(t, citation)}
      <textarea ref={fieldRadius} disabled={extract.isPending} name="text" required rows={4} value={draft ?? ''} onChange={event => setDraft(event.target.value)} />
    </label>
    <button className="primary" disabled={extract.isPending || !!preview.data}>{t('保存补录', 'Save text')}</button>
  </form>
}
