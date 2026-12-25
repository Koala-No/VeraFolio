import { Combobox } from './Popover'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { EmbeddingApproval, request } from './api'
import { useLanguage } from './language'
import type { Fingerprint, Retrieval, Selection } from './retrieval'
import { server } from './storage'

export function RetrievalSettings({ space, data }: { space: string; data: Retrieval }) {
  const { t } = useLanguage()
  const path = '/' + space + '/retrieval'
  const [backend, setBackend] = useState<string>()
  const [edited, setEdited] = useState(false)
  function markEdited() {
    setEdited(true)
    update.reset()
  }
  const cache = useQueryClient()
  const queryKey = ['retrieval', space]
  const update = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: (change: HTMLFormElement | { embedding_consent?: EmbeddingApproval['preview'] }) => {
      if (!(change instanceof HTMLFormElement)) return request<Retrieval>(path, 'POST', change)
      const data = new FormData(change)
      const selection: Selection = { provider: data.get('provider') as Selection['provider'], backend: data.get('backend') as Selection['backend'] }
      if (!server && selection.backend === 'qdrant') {
        selection.address = String(data.get('address'))
        selection.secret = String(data.get('key'))
        const key = change.elements.namedItem('key') as HTMLInputElement
        key.value = ''
      }
      return request<Retrieval>(path, 'PUT', selection)
    },
    onSuccess: data => {
      setEdited(false)
      cache.setQueryData(queryKey, data)
      void cache.invalidateQueries({ queryKey: ['middleware',space] })
    },
  })
  const { active, target, count, index_health, external } = data
  const fingerprint = (value: Fingerprint) => [
    value.backend === 'sqlite' ? 'LocalSqliteVec' : value.backend, value.model,
    t(`${value.dimension} 维`, `${value.dimension}D`),
    value.provider !== 'local' && value.endpoint, value.store_endpoint,
  ].filter(Boolean).join(' · ')
  const pending = index_health === 'needs_reindex'
  const preview = !data.quiz_pending && update.error instanceof EmbeddingApproval && update.error.preview
  const previewHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (preview) {
      previewHeading.current!.focus({ preventScroll: true })
      previewHeading.current!.scrollIntoView({ block: 'start' })
    }
  }, [preview])
  const heading = t('检索索引', 'Search index')
  if (data.quiz_pending) return <section aria-label={heading} className="om-index">
    <h2>{heading}</h2>
    <p>{t('交卷后可调整检索并重建索引。', 'Submit the quiz before changing or rebuilding the index.')}</p>
  </section>
  return (
    <section aria-label={heading} className="om-index">
      <div className="om-section-header">
        <h2>{heading}</h2>
        <span className={'om-badge om-badge-' + (pending ? 'warn' : 'ok')}>
          {pending ? t('需要重建索引', 'Rebuild needed') : t('索引就绪', 'Index ready')}
        </span>
      </div>
      <p>{t(`共 ${count} 份资料`, count === 1 ? '1 source' : `${count} sources`)}</p>
      <p>{t('当前索引', 'Current index')} · {fingerprint(active)}</p>
      {pending && <p>{t('目标索引', 'Next index')} · {fingerprint(target)}</p>}
      <form key={JSON.stringify(target)} onChange={markEdited} onSubmit={event => {
        event.preventDefault()
        update.mutate(event.currentTarget)
      }}>
        <fieldset disabled={update.isPending}>
          <div className="om-preferences">
            <label>{t('向量数据库', 'Vector database')}
              <Combobox name="backend" value={backend ?? target.backend} onChange={value => { setBackend(value); markEdited() }} options={[
                server ? {value:'pgvector',label:'pgvector'} : {value:'sqlite',label:'LocalSqliteVec'},
                {value:'qdrant',label:'Qdrant',disabled:!!server && !data.qdrant},
              ]} />
            </label>
            <label>{t('向量提供方', 'Embedding provider')}
              <Combobox name="provider" defaultValue={target.provider} onChange={markEdited} options={[
                {value:'local',label:t('本地词项向量','Local lexical vectors')},
                {value:'openai',label:external?.model ?? t('兼容 OpenAI 的服务','OpenAI-compatible'),disabled:!external},
              ]} />
            </label>
            {(backend ?? target.backend) === 'qdrant' && !server && <>
              <label>{t('Qdrant 地址', 'Qdrant URL')}<input name="address" type="url" required defaultValue={target.store_endpoint}
                onChange={event => { (event.target.form!.elements.namedItem('key') as HTMLInputElement).value = '' }} /></label>
              <label>{t('Qdrant 密钥', 'Qdrant key')}<input name="key" type="password" autoComplete="new-password"
                placeholder={t('同一地址可留空复用', 'Leave blank to reuse at same URL')} /></label>
            </>}
          </div>
          {server && <p className="om-muted-note">{data.qdrant ?? t('可在服务器配置 Qdrant 地址。', 'Configure a Qdrant URL on the hub.')}</p>}
          {!server && (backend ?? target.backend) === 'qdrant' && <p>{t('应用设置会先连接 Qdrant 检查地址和密钥。写入资料向量前会请你确认。', 'Applying settings checks your Qdrant URL and key. You will be asked before sending source vectors.')}</p>}
          {pending && edited && <p>{t('请先应用更改，再重建索引。', 'Apply changes before rebuilding the index.')}</p>}
          <div className="flex gap-2 flex-wrap">
            <button className="om-apply-index">{t('应用检索设置', 'Apply search settings')}</button>
            {pending && !edited && !preview && <button type="button" className="om-settings-submit" onClick={() => update.mutate({})}>{t('重建索引', 'Rebuild index')}</button>}
          </div>
        </fieldset>
      </form>
      {preview ? <section className="om-index-preview" aria-labelledby="om-index-preview-title">
        <h3 id="om-index-preview-title" tabIndex={-1} ref={previewHeading}>{t('外发预览', 'Request preview')}</h3>
        <p>{preview.provider} · {preview.model}</p>
        {preview.passages.map((text,i) => <blockquote key={i}>{text}</blockquote>)}
        <div className="flex gap-2 flex-wrap">
          <button onClick={() => update.reset()}>{t('取消外发', 'Cancel')}</button>
          <button className="om-settings-submit" onClick={() => update.mutate({ embedding_consent: preview })}>{t('授权并重建', 'Approve and rebuild')}</button>
        </div>
      </section> : update.isError && <p role="alert">{t('操作失败，旧索引已保留。请检查服务地址和模型维度。', 'Update failed. Previous index retained. Check the endpoint and dimensions.')}</p>}
      {update.isPending && <p role="status">{t('正在更新索引…', 'Updating index…')}</p>}
      {update.isSuccess && <p role="status">{update.variables instanceof HTMLFormElement
        ? t('已应用检索设置。', 'Search settings applied.') : t('已重建索引。', 'Index rebuilt.')}</p>}
    </section>
  )
}
