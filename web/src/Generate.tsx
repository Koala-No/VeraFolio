import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'
import type { QuizScope, Workbench } from './api'
import { useLanguage } from './language'

export function Generate({ space, active, close, pending, error, start }: {
  active: boolean; close: () => void; error: Error | null
  space: Workbench; pending: boolean; start: (scope: QuizScope) => void
}) {
  const { t, output } = useLanguage()
  const [excluded, setExcluded] = useState<string[]>([])
  const [omitted, setOmitted] = useState<string[]>([])
  const chapters = Object.keys(space.quiz_topics)
  const selected = chapters.filter(c => !excluded.includes(c))
  const topics = [...new Set(selected.flatMap(c => space.quiz_topics[c]))]
  const chosen = topics.filter(tag => !omitted.includes(tag))
  const title = t('按需组卷', 'Custom quiz')
  const back = t('返回学习工具', 'Back to tools')
  const available = error?.message.match(/^范围内只有 (\d+) 道题/)?.[1]
  return <section className="study-task" id="custom-quiz" hidden={!active} tabIndex={-1} aria-label={title}>
    <header>
      <button aria-label={back} title={back} onClick={close}><ArrowLeft aria-hidden />{back}</button>
      <h1>{title}</h1>
    </header>
    <form className="quiz-scope" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      start({ chapters: selected, topics: chosen, count: Number(data.get('count')), output_language: output })
    }}>
      <fieldset><legend>{t('章节', 'Chapters')}</legend>
        <div>{chapters.map(c => <label key={c}>
          <input type="checkbox" checked={!excluded.includes(c)} onChange={e =>
            setExcluded(e.target.checked ? excluded.filter(x => x !== c) : [...excluded, c])} />{c}</label>)}
        </div>
      </fieldset>
      <fieldset><legend>{t('考点', 'Topics')}</legend>
        <div>{topics.map(tag => <label key={tag}>
          <input type="checkbox" checked={!omitted.includes(tag)} onChange={e =>
            setOmitted(e.target.checked ? omitted.filter(x => x !== tag) : [...omitted, tag])} />{tag}</label>)}
          {!topics.length && <p className="om-muted-note">{t('请选择章节。', 'Select a chapter.')}</p>}
        </div>
      </fieldset>
      <footer>
        <label>{t('题数', 'Questions')}<input type="number" name="count" min={1} max={30} required defaultValue={1} /></label>
        <button className="primary" disabled={pending || !chosen.length}>{t('生成测验', 'Generate quiz')}</button>
      </footer>
      {error && <p role="alert">{available
        ? t(`范围内只有 ${available} 道题，请减少题数或扩大范围。`, `Only ${available} available. Ask for fewer questions or widen the scope.`)
        : t('请核对章节、考点和题数后重试。', 'Check the chapters, topics and question count, then retry.')}</p>}
    </form>
  </section>
}
