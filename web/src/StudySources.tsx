import { ArrowLeft, ChevronRight, LayoutGrid } from 'lucide-react'
import { flushSync } from 'react-dom'
import { server } from './storage'
import { Materials } from './Materials'
import { readingTitle } from './Reading'
import { masteryBadgeClass, masteryLabel } from './Results'
import type { StudySession } from './StudyShell'

export function StudySources({ shared, sources: pane }: Pick<StudySession, 'shared' | 'sources'>) {
  const { t, space, lesson, isPending, mutate, sourceRefresh, setMobilePane } = shared
  const {
    showSources, importSources, allowTasks, settings, hasPack, bankPicker, closeSource,
    setReadingChapter, jumpToCenter, cards, openSource, readingNavigation, refreshWorkspace,
    quizDock, setProgressHost, card, position, result, taskOpen, openTask, toolsTitle,
  } = pane
  return (
    <aside id="om-pane-left" className="om-pane-left" aria-label={t('资料与目录', 'Sources')} tabIndex={-1}>
      <div className="om-source-scroll">
        {showSources ? (
          <section className="om-pane-section">
            <Materials workbench={space} openOnMount={importSources && allowTasks} configureRetrieval={settings.configureRetrieval}
              openBank={hasPack && !server && bankPicker ? () => {
                flushSync(() => {
                  closeSource()
                  setReadingChapter(false)
                  jumpToCenter('om-pane-center')
                })
                bankPicker.click()
              } : undefined}
              open={(doc, page, quiz) => {
                const index = cards.findIndex(card => card.citation?.document_id === doc && card.citation.page === page)
                setMobilePane('center')
                if (quiz === 'media' || quiz === 'visual' || index < 0 || (quiz && (space.reading_only || server))) {
                  openSource(doc, page, quiz)
                  jumpToCenter('om-pane-center')
                } else if (quiz) mutate({ quiz_document: doc })
                else readingNavigation.select(index)
              }} refresh={(doc, pages, added) => refreshWorkspace('materials', doc, pages, added)} />
          </section>
        ) : (
          <section className="om-pane-section">
            {quizDock ? <div ref={setProgressHost} /> : space.draft ? (
              <>
                <p className="om-muted-note">{t('交卷后可查看学习资料。', 'Materials are available after submission.')}</p>
                <button onClick={() => jumpToCenter('om-pane-center')}>
                  <ArrowLeft aria-hidden /> {t('返回测验', 'Return to quiz')}
                </button>
              </>
            ) : <p className="om-muted-note">{t('冲刺进行中，可专注于当前优先任务。', 'Sprint in progress. Focus on your priorities.')}</p>}
          </section>
        )}
        {showSources && card && (
          <section className="om-pane-section">
            <div className="om-section-header">
              <h2 className="om-section-title">

                {t('本章目录', 'Chapter outline')}
              </h2>
              <span className="om-muted-note">{cards.length} {t('个考点', cards.length === 1 ? 'topic' : 'topics')}</span>
            </div>
            <nav className="om-outline" aria-label={t('本章目录', 'Chapter outline')}>
              {cards.map(({ topic, citation }, index) => {
                const masteryState = space.result?.summary.mastery[topic]
                const badge = masteryState
                  ? { label: masteryLabel(t, masteryState), tone: masteryBadgeClass(masteryState) }
                  : space.material_space && space.candidate_topics.includes(topic)
                    ? { label: t('待练习', 'Practice due'), tone: 'om-badge om-badge-accent' }
                    : index === position && !space.practice && !space.quiz_pending
                      ? { label: t('阅读中', 'Reading'), tone: 'om-badge om-badge-accent' }
                      : null
                return (
                  <button
                    key={topic}
                    className="om-topic-btn"
                    disabled={isPending}
                    aria-current={position === index ? 'step' : undefined}
                    onClick={() => readingNavigation.select(index)}
                  >
                    <span className="grow min-w-0">{space.material_space && citation && !space.quiz_pending
                      ? readingTitle(t, citation) : lesson(topic)}</span>
                    {badge && <span className={badge.tone + ' om-topic-badge'}>{badge.label}</span>}
                  </button>
                )
              })}
            </nav>
          </section>
        )}
        {!sourceRefresh && !card && result && (
          <section className="om-pane-section">
            <div className="om-section-header">
              <h2 className="om-section-title">

                {t('本章考点', 'Chapter topics')}
              </h2>
              <span className="om-muted-note">{result.attempts.length} {t('个考点', result.attempts.length === 1 ? 'topic' : 'topics')}</span>
            </div>
            <nav className="om-outline" aria-label={t('本章考点', 'Chapter topics')}>
              {result.attempts.map(({ topic, question_id }) => {
                const state = result.summary.mastery[topic]
                const label = (
                  <>
                    <span className="grow min-w-0">{lesson(topic)}</span>
                    {state && (
                      <span className={masteryBadgeClass(state) + ' om-topic-badge'}>
                        {masteryLabel(t, state)}
                      </span>
                    )}
                  </>
                )
                return space.practice ? (
                  <div key={question_id} className="om-topic-row">{label}</div>
                ) : (
                  <a
                    key={question_id}
                    href={'#' + question_id}
                    className="om-topic-btn"
                    onClick={(event) => jumpToCenter(question_id, event)}
                  >
                    {label}
                  </a>
                )
              })}
            </nav>
          </section>
        )}
      </div>
      <footer className="om-pane-footer">
        {allowTasks && (
          <button className="om-study-action" id="open-study-tools" aria-controls="om-pane-center"
            aria-current={taskOpen ? 'page' : undefined} onClick={() => openTask('study-tools')}>
            <LayoutGrid aria-hidden />{toolsTitle}<ChevronRight aria-hidden />
          </button>
        )}
        {settings.trigger}
      </footer>
    </aside>
  )
}
