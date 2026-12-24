import { fieldRadius } from './fieldRadius'
import { useState } from 'react'
import { BookOpen, ChevronDown, Download, Headphones } from 'lucide-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { request } from './api'
import { useLanguage } from './language'
import { locator } from './Reading'
import type { Episode, Line } from './podcast'
import { audioRequirement, type Middleware } from './providers'
import { saveFile } from './saveFile'
import { server } from './storage'
import { sourceSpans, type Heading, type StudySummary } from './study'

export function Podcast({ path, sections, heading }: {
  path: string; sections: StudySummary['sections']; heading: (item: Heading) => string
}) {
  const { t, output } = useLanguage()
  const [open, setOpen] = useState<boolean>()
  const audio = useQuery({
    queryKey: ['audio', path], queryFn: () => request<Middleware>(path.replace(/study$/, 'middleware')),
    enabled: !!server && !!open, gcTime: 0,
  })
  const options = sections.flatMap(section => {
    const { id, citation, document_id, unit_index, fingerprint } = section
    if (!citation) return []
    let quote = '', hasText = false
    for (const { role, text } of sourceSpans(citation.page_text)) {
      if (role !== 'text') continue
      hasText = true
      if (Array.from(text).length <= 500) {
        quote = text
        break
      }
      const clause = /^(.{1,500}?)(?:[，；;]|,(?!\d))/u.exec(text)
      if (clause && !quote) quote = clause[1]
    }
    return hasText ? [{ id, title: heading(section), document_id, unit_index, fingerprint, quote }] : []
  })
  const [episode, setEpisode] = useState<Episode>()
  const script = useMutation({
    mutationFn: (body: Episode) => request<Line[]>(path + '/podcast', 'POST', body),
    networkMode: 'always', gcTime: 0,
  })
  const download = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: async (mp3: boolean) => {
      if (mp3) {
        const bytes = await request<Uint8Array<ArrayBuffer>>(path + '/podcast/audio', 'POST', episode)
        await saveFile('review.mp3', bytes, 'audio/mpeg')
      } else {
        const lines = await request<Line[]>(path + '/podcast', 'POST', episode)
        const text = lines.map(line => line.speaker + ' · ' + line.text + '\n[' + line.citation.document +
          ' · ' + locator(t, line.citation) + ' · ' + (line.start + 1) + ']').join('\n\n')
        await saveFile('review.txt', new TextEncoder().encode(text), 'text/plain;charset=utf-8')
      }
    },
  })
  if (!options.length) return null
  const name = t('复习播客', 'Review podcast')
  const language = script.data ? episode!.language : output
  const requirement = server && audio.isPending ? t('检查语音包中…', 'Checking voices…')
    : audioRequirement(t, language, audio.data?.audio_languages)
  return <details className="review-podcast" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Headphones aria-hidden />{name}<ChevronDown aria-hidden /></summary>
    {open !== undefined && <section aria-label={name}>
      <form hidden={!!script.data} onInput={() => { script.reset(); download.reset() }} onSubmit={e => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const quotes = options.flatMap(({id, document_id, unit_index, fingerprint}) =>
          data.has(id) ? [{document_id, unit_index, fingerprint, quote: String(data.get('quote-' + id))}] : [])
        const body = { language: output, quotes }
        setEpisode(body)
        script.mutate(body)
      }}>
        <p className="om-muted-note">{t('选 1 至 8 节，引文可换成同页原句。', 'Choose 1 to 8 sections. Use quotes from the same page.')}</p>
        <fieldset disabled={script.isPending || download.isPending}>
          {options.map(({id, title, quote}, i) => <div key={id}>
            <label className="flex gap-2 items-center"><input type="checkbox" name={id} defaultChecked={i < 8 && !!quote} />{title}</label>
            <textarea ref={fieldRadius} aria-label={t('引文 ', 'Quote ') + (i + 1)} name={'quote-' + id} defaultValue={quote} rows={2} maxLength={500}/>
          </div>)}
        </fieldset>
        <button className="primary" disabled={script.isPending || download.isPending}>{t('生成双人脚本', 'Create dialogue')}</button>
      </form>
      {script.error && <p role="alert">{t('请核对勾选数量和原文。', 'Check your section count and quotes.')}</p>}
      {script.data && episode!.quotes.map(({document_id}, i) => {
        const question = script.data![2 * i], answer = script.data![2 * i + 1]
        const { citation } = question
        const target = 'episode-' + document_id + ':' + citation.page
        const location = locator(t, citation)
        return <div key={i} className="podcast-turn">
          <strong>{question.speaker}</strong><p>{question.text}</p>
          <strong>{answer.speaker}</strong><p>{answer.text}</p>
          <a href={'#' + target} title={citation.document + ' · ' + location} onClick={e => {
            e.preventDefault()
            const section = document.getElementById(target)!
            section.focus()
            section.scrollIntoView({block:'start'})
          }}><BookOpen aria-hidden /><span className="sr-only">{citation.document} · </span>{location}</a>
        </div>
      })}
      {script.data && <footer>
        <button disabled={download.isPending} onClick={() => { script.reset(); download.reset() }}>{t('修改引文', 'Edit quotes')}</button>
        <button className="primary" disabled={download.isPending} onClick={() => download.mutate(false)}><Download aria-hidden />{t('导出脚本', 'Export script')}</button>
        {!requirement && <button disabled={download.isPending} onClick={() => download.mutate(true)}>{t('下载 MP3', 'Download MP3')}</button>}
      </footer>}
      {download.isPending && <p role="status">{t('正在准备下载…', 'Preparing download…')}</p>}
      {download.error && <p role="alert">{t('导出失败，请核对原文和语音包。', 'Export failed. Check sources and speech voices.')}</p>}
      {requirement && <p className="om-muted-note">{requirement}</p>}
    </section>}
  </details>
}
