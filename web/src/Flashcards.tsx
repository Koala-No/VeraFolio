import { fieldRadius } from './fieldRadius'
import { ArrowLeft, BookMarked, ChevronDown, Download, Layers } from 'lucide-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { request, type Workbench } from './api'
import { lessonText } from './lessonText'
import { useLanguage } from './language'
import { Figures, locator } from './Reading'
import { server } from './storage'
import { saveFile } from './saveFile'
import type { Note } from './deck'

class CardValidationError extends Error {}

export function Flashcards({ space, active, close }: { space: Workbench; active: boolean; close: () => void }) {
  const { t, ui, output } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const path = '/' + space.id + '/study/deck'
  const { data, error, isFetching } = useQuery({
    queryKey: ['deck', space.id, space.coverage], queryFn: () => request<Note[]>(path),
    networkMode: 'always', gcTime: 0, refetchOnWindowFocus: false, enabled: active,
  })
  const titles = {
    definition: t('定义 · 问答', 'Definition · Q&A'), formula: t('公式 · 填空', 'Formula · Cloze'),
    selection: t('原文选段', 'Selection'), mistake: t('错题与不确定作答', 'Mistakes and uncertain answers'),
  }
  const download = useMutation({
    networkMode: 'always',
    mutationFn: async ({ fields, format }: { fields: FormData; format: string }) => {
      const selected = data!.filter(n => fields.has(n.guid))
      if (!selected.length) throw new CardValidationError(t('请勾选卡片。', 'Select cards to export.'))
      const fresh = await request<Note[]>(path)
      const notes = selected.map(n => {
        if (!fresh.some(current => current.guid === n.guid && current.back === n.back && current.front === n.front &&
          current.citation.page_text === n.citation.page_text && current.citation.passage === n.citation.passage))
          throw new CardValidationError(t('来源已变化，请重新生成。', 'Sources changed. Rebuild the deck.'))
        const front = String(fields.get('front' + n.guid)).trim()
        const back = String(fields.get('back' + n.guid)).trim()
        if (!front || !back) throw new CardValidationError(t('请补全卡片内容。', 'Fill both sides of the card.'))
        return { ...n, front, back }
      })
      const file = format === 'apkg' && server
        ? await request<Uint8Array<ArrayBuffer>>(path + '.apkg', 'POST',
          notes.map(({ guid, front, back }) => ({ guid, front, back })))
        : await (await import('./anki')).exportNotes(space, notes, format)
      await saveFile('VeraFolio.' + format, file, format === 'tsv' ? 'text/tab-separated-values' : 'application/octet-stream')
    },
  })
  function prompt(note: Note) {
    if (note.track !== 'definition' && note.track !== 'formula') return note.front
    const { document, page } = note.citation
    const title = note.front === document + ' · Page ' + page ? document + ' · ' + locator(t, note.citation) : note.front
    return title + (note.track === 'definition'
      ? output === 'en-US' ? ' · Recall the definition.' : ' · 核心定义是什么？'
      : output === 'en-US' ? ' · Complete the formula.' : ' · 请补全公式。')
  }
  const title = t('记忆卡组', 'Flashcard deck')
  const back = t('收起卡组', 'Close deck')
  return <section className="study-task" hidden={!active} id="flashcards" tabIndex={-1} aria-label={title}>
    <header>
      <button aria-label={back} title={back} onClick={close}><ArrowLeft aria-hidden /></button>
      <h1>{title}</h1>
      {!!data?.length && !isFetching && !error && <span className="om-muted-note">{t(
        data.length + ' 张', data.length + (data.length === 1 ? ' card' : ' cards'))}</span>}
    </header>
    {error ? <p role="alert">{t('无法读取卡组，请重新打开。', 'Could not load the deck. Reopen it to retry.')}</p> :
      download.error && <p role="alert">{download.error instanceof CardValidationError ? download.error.message :
        t('导出失败，请检查保存位置后重试。', 'Export failed. Check the save location and retry.')}</p>}
    {isFetching && <p role="status">{t('正在核对出处…', 'Checking sources…')}</p>}
    {!isFetching && !error && data && !data.length && <div className="deck-empty">
      <Layers aria-hidden />
      <h2>{t('暂无闪卡', 'No flashcards yet')}</h2>
      <p>{t('选中原文转为闪卡，或从汇总中提取定义和公式。',
        'Save a passage or compile a summary with definitions or formulas.')}</p>
      <p className="om-muted-note">{t('错题、提示后作答和不确定作答会自动加入。',
        'Incorrect, hint-assisted and uncertain answers are added automatically.')}</p>
    </div>}
    {!!data?.length && <form hidden={isFetching || !!error} className="deck-editor" onSubmit={event => {
      event.preventDefault()
      const submit = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement
      download.mutate({ fields: new FormData(event.currentTarget), format: submit.value })
    }}>
      <div className="deck-export">
        <p className="om-muted-note">{t('修改仅用于本次导出。Anki 包含原文插图。', 'Edits apply to this export. Anki packages include source images.')}</p>
        {['apkg', 'tsv'].map(format => <button key={format} disabled={download.isPending} value={format}>
          <Download aria-hidden />{t('导出 .', 'Export .') + format}</button>)}
      </div>
      {data.map((note, i) => <fieldset key={note.guid}>
        <legend><label className="flex items-center gap-2">
          <input type="checkbox" defaultChecked name={note.guid} />{i + 1} · {titles[note.track]}
        </label></legend>
        <label>{t('正面 ', 'Front ') + (i + 1)}<textarea ref={fieldRadius} name={'front' + note.guid} defaultValue={prompt(note)} /></label>
        <label>{t('背面 ', 'Back ') + (i + 1)}<textarea ref={fieldRadius} name={'back' + note.guid} defaultValue={note.back} /></label>
        <details>
          <summary><BookMarked aria-hidden />{t('查看原文出处', 'View source')} · {locator(t, note.citation)}<ChevronDown aria-hidden /></summary>
          <p className="om-muted-note">{note.citation.document_id ? note.citation.document : lesson(note.citation.document)} · {locator(t, note.citation)}</p>
          <blockquote>{note.citation.document_id ? note.citation.passage : lesson(note.citation.passage)}</blockquote>
          <Figures citation={note.citation} />
        </details>
      </fieldset>)}
    </form>}
  </section>
}
