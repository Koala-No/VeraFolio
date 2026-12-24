import { fieldRadius } from './fieldRadius'
import { AnswerMarkdown } from './AnswerMarkdown'
import { ArrowLeft, List, MessagesSquare, PencilLine } from 'lucide-react'
import { Activity, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { request, type Workbench } from './api'
import { useLanguage } from './language'
import { curriculum } from './curriculum.ts'
import { englishLesson, lessonText } from './lessonText'
import { Podcast } from './PodcastPanel'
import { locator, Reading } from './Reading'
import { ReaderDisplayControls } from './ReaderDisplay'
import { Tutor, WidgetText } from './Tutor'
import { SelectionConsent, selectionRequest } from './Selection'
import type { Anchor, Heading, Revision, SelectionPreview, StudySummary, SummaryEdit, Thread } from './study'

export function Summary({ space, active, close }: { space: Workbench; active: boolean; close: () => void }) {
  const { t, ui } = useLanguage()
  const client = useQueryClient()
  const path = '/' + space.id + '/study'
  const queryKey = ['study', space.id, space.coverage]
  const { data, error, isFetching } = useQuery({
    queryKey, queryFn: () => request<StudySummary>(path), gcTime: 0, networkMode: 'always', enabled: active,
  })
  const defaults = new Map(data?.outline.map(item=>[item.document_id + ':' + item.unit_index, item.title]))
  function heading({ title, document_id, unit_index: page }: Heading) {
    const suffix = ' · Page ' + page
    if (!title.endsWith(suffix) || defaults.get(document_id + ':' + page) !== title) return title
    return lessonText(document_id, ui)(title.slice(0, -suffix.length)) + ' · ' + locator(t, {page})
  }
  const [editing, setEditing] = useState(false)
  const save = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: (change: SummaryEdit) =>
      request<StudySummary>(path, 'id' in change ? 'PATCH' : 'PUT', change),
    onSuccess: updated => {
      client.setQueryData(queryKey, updated)
      void client.invalidateQueries({queryKey:['memory',space.id]})
      setEditing(false)
    },
  })
  const kinds = {
    definition: t('核心定义', 'Definition'), convention: t('教材约定', 'Convention'),
    formula: t('公式', 'Formula'), pitfall: t('边界易错点', 'Boundary and pitfalls'),
    excerpt: t('原文摘录', 'Excerpt'), widget: t('图示', 'Diagram'),
  }
  const title = t('资料信息汇总', 'Study summary')
  const back = t('收起汇总', 'Close summary')
  const edit = t('编辑大纲', 'Edit outline')
  return <section className="study-task" hidden={!active} aria-label={title} id="study-summary" tabIndex={-1}>
    <header>
      <button aria-label={back} title={back} onClick={close}><ArrowLeft aria-hidden /></button>
      <h1>{title}</h1>
      {!!data?.sections.length && !editing && !error && <>
        <button aria-label={edit} title={edit} onClick={() => setEditing(true)}><List aria-hidden /><span>{edit}</span></button>
        <ReaderDisplayControls />
      </>}
    </header>
    {error ? <p role="alert">{t('无法读取汇总，请重新打开。', 'Could not load the summary. Reopen it to retry.')}</p> :
      save.error && <p role="alert">{'outline' in save.variables
        ? t('请至少选择一个小节，核对标题和资料范围后重试。', 'Choose at least one section and check the titles and scope.')
        : t('未能保存修改，请核对小节原文后重试。', 'Could not save changes. Check the source and retry.')}</p>}
    {isFetching && <p role="status">{t('正在核对出处…', 'Checking sources…')}</p>}
    {data && !error && <Activity mode={isFetching ? 'hidden' : 'visible'}>{editing || !data.sections.length ? <>
      {!data.outline.length ? <p>{t('请在当前范围内添加资料。', 'Add a source in the current scope.')}</p> :
        <form className="summary-outline" onSubmit={event => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const outline = data.outline.flatMap((item, i) => {
            if (!fields.has('include' + i)) return []
            const title = String(fields.get('title' + i))
            return [title === heading(item) ? item : { ...item, title }]
          })
          save.mutate({ outline })
        }}>
          <p className="om-muted-note">{t('勾选要汇总的小节，标题可编辑。', 'Choose sections and edit their titles.')}</p>
          <div className="outline-list">{data.outline.map((item, i) => {
            const previous = data.sections.find(s => s.document_id === item.document_id && s.unit_index === item.unit_index)
            return <fieldset key={item.document_id + ':' + item.unit_index}>
              <label title={heading(item)}>
                <input type="checkbox" aria-label={heading(item)} name={'include' + i} defaultChecked={!data.sections.length || !!previous} />
              </label>
              <input aria-label={t('小节标题 ', 'Section title ') + (i + 1)} required name={'title' + i}
                maxLength={160} defaultValue={heading(previous ?? item)} />
            </fieldset>
          })}</div>
          <footer>
            {!!data.sections.length && <button type="button" onClick={() => setEditing(false)}>{t('取消编辑', 'Cancel edit')}</button>}
            <button className="primary" disabled={save.isPending}>{t('按大纲生成', 'Compile summary')}</button>
          </footer>
        </form>}
    </> : <>
      <Podcast key={data.sections.map(s => s.id + s.fingerprint + s.stale).join()}
        path={path} sections={data.sections} heading={heading} />
      {space.tutor_available && (space.domain.pack || space.domain.skills.length > 0) &&
        data.sections.some(s => s.citation) && <details>
          <summary className="min-h-11 cursor-pointer">{t('请模型汇总原文','Ask for a source summary')}</summary>
          <Tutor space={space} task="summary" initial={(t('根据原文汇总要点。','Summarize the sources. ') +
            data.sections.filter(s => s.citation).map(heading).join(' · ')).slice(0,500)} />
        </details>}
      {data.sections.map(({ id, citation, blocks, ...item }) => <section key={id} tabIndex={-1} id={'episode-' + id} className="summary-section">
        <h2>{heading(item)}</h2>
        {citation && defaults.get(id) !== item.title && <p className="om-muted-note">{citation.document} · {locator(t, citation)}</p>}
        {!citation ? <div className="flex flex-wrap items-center gap-2">
          <span className="om-badge om-badge-warn">{t('来源已变化', 'Source changed')}</span>
          <p>{t('刷新将更新摘录，移除不在范围内的小节。', 'Refresh to update excerpts or remove this section if out of scope.')}</p>
          <button disabled={save.isPending} onClick={() => save.mutate({ id })}>{t('刷新小节', 'Refresh section')}</button>
        </div> : blocks.map(({ kind, text, start, note }) => {
          const translate = item.document_id === curriculum?.id && ui === 'en-US'
          const passage = translate ? englishLesson(text) : text
          const offset = translate ? englishLesson(citation.page_text).indexOf(passage) : start
          return <div key={start} className="summary-block">
            <h3>{kinds[kind]}</h3>
            {note ? <p className="reader-prose whitespace-pre-wrap">{note}</p> :
              <WidgetText space={space} text={passage} citation={citation} offset={offset} />}
            <div className="summary-tools">
              {space.tutor_available && kind !== 'widget' &&
                <NoteCompanion key={JSON.stringify([item.fingerprint, start, note])} path={path}
                  anchor={{ document_id: item.document_id, unit_index: item.unit_index,
                    fingerprint: item.fingerprint, start, quote: text, field: 'source' }}
                  note={note} saving={save.isPending} accept={save.mutate} />}
              <Reading citation={{ ...citation, passage: text }} offset={start} />
            </div>
          </div>
        })}
      </section>)}
    </>}</Activity>}
  </section>
}

function NoteInlineReviews({ before, after }: Pick<Revision,'before'|'after'>) {
  const a = Array.from(before), b = Array.from(after)
  let first = 0, endA = a.length, endB = b.length
  while (first < endA && a[first] === b[first]) first++
  while (first < endA && first < endB && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  return <p className="reader-prose whitespace-pre-wrap">{a.slice(0,first).join('')}
    {first < endA && <del>{a.slice(first,endA).join('')}</del>}
    {first < endB && <ins>{b.slice(first,endB).join('')}</ins>}{b.slice(endB).join('')}</p>
}

function NoteCompanion({ path, anchor, note, saving, accept }: {
  path: string; anchor: Anchor; note?: string; saving: boolean; accept: (edit: Revision) => void
}) {
  const { t, output } = useLanguage()
  const [open,setOpen] = useState(false)
  const [proposal,setProposal] = useState('')
  const [question,setQuestion] = useState('')
  const [discussion,setDiscussion] = useState<Thread['turns']>([])
  const [preview,setPreview] = useState<{ consent: SelectionPreview; rewrite: boolean }>()
  const before = note ?? anchor.quote
  const change = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: ({ query, consent, direct }: { query: string; rewrite: boolean; consent?: SelectionPreview; direct?: boolean }) =>
      selectionRequest(path + '/selection', {
        anchor, query, note: proposal || note, output_language: output, preview: !direct && !consent, consent,
      }, direct),
    onMutate: () => setPreview(undefined),
    onSuccess: (result, { rewrite }) => {
      if ('preview' in result) return setPreview({ consent: result.preview, rewrite })
      const last = result.turns.at(-1)!
      if (rewrite) setProposal(last.answer.trim())
      else setDiscussion(turns => [...turns, last])
      setQuestion('')
    },
  })
  const rewrite = t('保留原意，改写这段笔记。只返回完整的替换段落。','Preserve the meaning. Return only the revised paragraph.')
  const pending = preview?.consent.output_language === output ? preview : undefined
  const same = proposal === before
  return <div className="vf-note">
    <button aria-expanded={open} onClick={()=>setOpen(!open)}><MessagesSquare aria-hidden />{t('讨论本段','Discuss paragraph')}</button>
    {(open || proposal) && <fieldset className="grid min-w-0 gap-2" disabled={saving || change.isPending}>
      {proposal && (same ? <p role="status">{t('建议与本段相同。','No changes suggested.')}</p> :
        <section aria-label={t('待确认修改','Pending revision')} className="vf-diff">
          <strong><PencilLine aria-hidden />{t('待确认修改','Pending revision')}</strong>
          <NoteInlineReviews before={before} after={proposal} />
          <div className="flex flex-wrap gap-2">
            <button className="primary" onClick={()=>accept({
              id:anchor.document_id+':'+anchor.unit_index, fingerprint:anchor.fingerprint, start:anchor.start, before, after:proposal,
            })}>{t('接受修改','Accept change')}</button>
            <button onClick={()=>{setProposal('');setPreview(undefined);setQuestion('')}}>{t('拒绝修改','Reject change')}</button>
            <button onClick={()=>{
              setOpen(true)
              setPreview(undefined)
              setQuestion(t('请解释这项改写的理由。','Explain this revision.'))
            }}>{t('继续讨论','Discuss further')}</button>
          </div>
        </section>)}
      {open && <>
        {discussion.map(turn=><div key={turn.id}>
          <blockquote>{turn.query}</blockquote><AnswerMarkdown text={turn.answer}/>
        </div>)}
        <label>{t('段落追问','Follow-up on this paragraph')}
          <textarea ref={fieldRadius} value={question} maxLength={500} onChange={e=>{setPreview(undefined);setQuestion(e.target.value)}}/>
        </label>
        {pending ? <SelectionConsent preview={pending.consent} cancel={()=>setPreview(undefined)}
          send={()=>change.mutate({query:pending.consent.query, ...pending})}/> :
          <div className="flex flex-wrap gap-2">
            {(!proposal || same) && <button onClick={()=>change.mutate({
              query: rewrite, rewrite:true,
            })}>{t('预览改写请求','Preview rewrite')}</button>}
            <button disabled={!question.trim()} onClick={()=>change.mutate({query:question.trim(),rewrite:false})}>
              {t('预览选段外发','Preview sharing')}
            </button>
            <button className="primary" disabled={!question.trim()}
              onClick={()=>change.mutate({query:question.trim(),rewrite:false,direct:true})}>{t('发送给 AI','Send to AI')}</button>
          </div>}
      </>}
      {change.isPending && <p role="status">{t('正在处理本段…','Working on this paragraph…')}</p>}
      {change.error && <p role="alert">{t('请核对原文和模型服务后重试。','Check the source and model, then retry.')}</p>}
    </fieldset>}
  </div>
}
