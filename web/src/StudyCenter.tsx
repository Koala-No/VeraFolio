import { MediaStudy } from './MediaStudy'
import { InkLayer } from './Ink'
import { ArrowLeft, ArrowRight, BookOpen, ChevronUp } from 'lucide-react'
import { Conventions } from './Conventions'
import { server } from './storage'
import { VisualPractice } from './VisualPractice'
import { QuestionEntry } from './Materials'
import { ReaderDisplayControls, ReaderPage } from './ReaderDisplay'
import { Figures, QuestionReference, Reading, readingTitle, SourceReview } from './Reading'
import { ReadingNeighbors } from './ReadingNavigation'
import { isQuestionFile } from './markdown'
import { Selectable } from './Selection'
import { Planner } from './Planner'
import { Flashcards } from './Flashcards'
import { Generate } from './Generate'
import { DomainPack } from './packs/DomainPack'
import { Summary } from './StudySummary'
import { Quiz } from './Quiz'
import { PersonalHistory, ResultsReview } from './Results'
import { Practice } from './Practice'
import { Tutor, WidgetText } from './Tutor'
import { Brief } from './LearnerMemory'
import { StudyTools } from './StudyTools'
import type { StudySession } from './StudyShell'

export function StudyCenter({ shared, center: pane }: Pick<StudySession, 'shared' | 'center'>) {
  const { t, space, lesson, isDesktop, isPending, mutate, sourceRefresh, setMobilePane } = shared
  const {
    center, task, allowTasks, readingOffset, taskOpen, available, openTask, closeTask, reviewQueue,
    setReviewQueue, quizError, hasPack, review, setBankPicker, readingChapter,
    setReadingChapter, showPack, quizDock, leftCollapsed, progressHost, rightCollapsed,
    sheetHost, setFocusSummary, setRightTab, setRightCollapsed, setScrollTarget, showSources,
    closeSource, reviewed, reviewedIndex, source, setContinuous, readingNavigation, sourceNote,
    result, showPracticeQueue, card, questions, setLeftCollapsed, continuous, showTutor, prefill, jumpToCenter, position, cards, files, showReading,
    settings,
  } = pane
  const sections = card?.citation?.document_id ? files.get(card.citation.document_id) : undefined
  const readable = sections && sections.length > 1 && !isQuestionFile(card!.citation!.page_text)
  const expanded = readable && continuous
  const section = readable ? sections.indexOf(position) : -1
  return (
    <section key="center" id="om-pane-center" className="om-pane-center om-scroll-pane" ref={center}
      onScroll={event => {
        if (!task && allowTasks && event.currentTarget.clientHeight) readingOffset.current = event.currentTarget.scrollTop
      }}
      aria-label={t('学习主区', 'Study')} tabIndex={-1}>
      <ReaderPage>
        {taskOpen && task === 'study-tools' && <StudyTools available={available} open={openTask} back={closeTask} />}
        {available['study-plan'] && <div className="contents" hidden={taskOpen && task !== 'study-plan'}>
          <Planner key={space.id} space={space.id} queue={task === 'study-plan' ? reviewQueue : null}
            setQueue={queue => {
              if (queue === null) return closeTask()
              setReviewQueue(queue)
              if (task !== 'study-plan') openTask('study-plan')
            }} />
        </div>}
        {available.flashcards && <Flashcards space={space} active={task === 'flashcards'} close={closeTask} />}
        {available['study-summary'] && <Summary space={space} active={task === 'study-summary'} close={closeTask} />}
        {available['custom-quiz'] && <Generate space={space} active={task === 'custom-quiz'} close={closeTask}
          pending={isPending} error={quizError} start={generate_quiz => mutate({ generate_quiz })} />}
        <div className="contents" hidden={taskOpen}>
        {!server && !sourceRefresh && !space.practice && <Brief space={space} />}
        {hasPack && <div className="contents" hidden={!!review}>
          <DomainPack key={space.id + space.domain.pack} space={space} ref={setBankPicker}
            reading={readingChapter} onRead={setReadingChapter} />
        </div>}
        <div className="contents" hidden={showPack}>
        {space.draft && (
          <Quiz
            key={space.draft.batch_token}
            space={space}
            pending={isPending}
            study={mutate}
            progressHost={quizDock && !leftCollapsed ? progressHost : null}
            sheetHost={quizDock && !rightCollapsed ? sheetHost : null}
            onSubmitted={() => {
              setFocusSummary(true)
              setRightTab('ledger')
              if (isDesktop) setRightCollapsed(false)
              else {
                setMobilePane('right')
                setScrollTarget('om-pane-center')
              }
            }}
          />
        )}
        {sourceRefresh && !space.practice ? null : review && showSources ? (
          review.quiz === 'media' ? <MediaStudy key={review.path} path={review.path} close={closeSource} /> :
          review.quiz === 'visual' ? <VisualPractice key={review.path} space={space.id} path={review.path} close={closeSource} /> :
          <>
            {reviewed && reviewed.length > 1 && reviewedIndex !== undefined && !isQuestionFile(source.data!.page_text) && (
              <button type="button" className="self-start" disabled={isPending} onClick={() => {
                setContinuous(true)
                readingNavigation.select(reviewedIndex)
              }}><BookOpen aria-hidden/>{t('连续阅读', 'Continuous reading')}</button>
            )}
            <SourceReview sourceNote={sourceNote} key={review.path + review.quiz} source={source} quiz={review.quiz}
              close={closeSource}
              renderMarkdown={(unit,body) => <WidgetText space={space} text={body} citation={unit} field="source" />} />
          </>
        ) : result ? (
          <ResultsReview space={space} result={result} pending={isPending} study={mutate} />
        ) : space.practice || showPracticeQueue ? (
          space.practice ? (
            <Practice
              key={space.practice.batch_token}
              card={space.practice}
              space={space}
              pending={isPending}
              study={mutate}
            />
          ) : (
            <article className="om-card" aria-label={t('学习区', 'Study area')}>
              <div className="om-card-header">
                <div>
                  <div className="eyebrow">{t('逐题练 · 待选题', 'Practice · Choose a question')}</div>
                  <h1>{lesson(space.chapter)}</h1>
                </div>
              </div>
              <p>{t('当前考点已核验题池已完成，可选择以下 AI 变式继续练习。', 'You finished the verified questions. Choose an AI variant to keep practicing.')}</p>
              <div className="flex flex-wrap gap-2">
                {space.candidate_topics.map((topic) => (
                  <button
                    key={topic}
                    className="primary"
                    disabled={isPending}
                    onClick={() => mutate({ practice: topic, round_token: space.id })}
                  >
                    {t('开始 AI 变式 ·', 'Start AI variant ·')} {lesson(topic)}
                  </button>
                ))}
              </div>
            </article>
          )
        ) : space.draft ? null : (
          <article className="om-card" aria-label={t('学习区', 'Study area')}
            id={readable ? undefined : 'om-current-reading'} tabIndex={-1}>
            {space.conflict && <Conventions conflict={space.conflict} pending={isPending} study={mutate} />}
            {!card && !questions.length && (
              <div className="om-empty-chapter">

                <h1>{lesson(space.chapter)}</h1>
                <p className="om-muted-note">
                  {space.study_mode === 'learn_then_test' ? t('本章暂无讲解卡', 'No lessons yet') : t('本章暂无题目', 'No questions yet')}
                  {showSources && isDesktop && !leftCollapsed && t('，请从左侧「导入资料」开始。', '. Choose Import materials on the left to start.')}
                </p>
                {showSources && (!isDesktop || leftCollapsed) && (
                  <a href="#om-pane-left" onClick={() => {
                    setLeftCollapsed(false)
                    setMobilePane('left')
                  }}>
                    {t('前往资料', 'Go to Sources')} <ArrowRight aria-hidden />
                  </a>
                )}
              </div>
            )}
            {card && (
              <>
                {expanded && <ReadingNeighbors key={'before-' + card.topic} {...readingNavigation}
                  before indices={sections.slice(0, section)}/>}
                {readable && <div id="om-current-reading" tabIndex={-1} className="om-reading-switch">
                  <span>{card.citation!.document} · {t(`第 ${section + 1} / ${sections.length} 段`, `Section ${section + 1} of ${sections.length}`)}
                    {expanded && <strong>{t('当前追问和批注位置', 'Active for questions and notes')}</strong>}
                  </span>
                  <button type="button" aria-pressed={continuous} onClick={() => {
                    setContinuous(!continuous)
                    setScrollTarget('om-current-reading')
                  }}><BookOpen aria-hidden/>{t('连续阅读', 'Continuous reading')}</button>
                </div>}
                <InkLayer heading={<><h1 aria-live="polite">{space.material_space && card.citation && !space.quiz_pending
                  ? readingTitle(t, card.citation) : lesson(card.title)}</h1><ReaderDisplayControls /></>}
                  citation={space.quiz_pending ? undefined : card.citation}>
                  <WidgetText text={lesson(card.body)} space={space} onPrompt={showTutor ? text => prefill.current!(text) : undefined}
                    citation={space.quiz_pending ? undefined : card.citation} field={space.material_space ? 'source' : 'body'} />
                </InkLayer>
                {card.citation && !space.quiz_pending && <Figures citation={card.citation} />}
                {card.citation && !space.quiz_pending && <QuestionReference citation={card.citation} />}
                {card.comparison ? (
                  <table className="comparison">
                    <caption>{lesson(card.formula)}</caption>
                    <thead>
                      <tr>
                        <th>{t('结构', 'Structure')}</th>
                        <th>{t('规则', 'Rule')}</th>
                        <th>{t('取出顺序', 'Removal order')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {card.comparison.map(([name, rule, order]) => (
                        <tr key={name}>
                          <th scope="row">{lesson(name)}</th>
                          <td>{lesson(rule)}</td>
                          <td>
                            {[...order].map((letter) => (
                              <span key={letter}>{letter}</span>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  card.formula && (
                    <Selectable citation={space.quiz_pending ? undefined : card.citation} field="formula">
                      <section className="formula" aria-label={t('公式', 'Formula')} tabIndex={0}>
                        {card.formula}
                      </section>
                    </Selectable>
                  )
                )}
                {expanded && <ReadingNeighbors key={'after-' + card.topic} {...readingNavigation}
                  indices={sections.slice(section + 1)}/>}
                {expanded && <button type="button" className="om-return-to-section" onClick={() => jumpToCenter('om-current-reading')}>
                  <ChevronUp aria-hidden/>{t('回到当前段', 'Return to active section')} · {readingTitle(t, card.citation!)}
                </button>}
                {card.citation && (
                  <Reading
                    key={card.topic + '-' + space.conflict?.active}
                    sourceNote={sourceNote}
                    citation={card.citation}
                    url={space.material_space ? undefined : `/${space.id}/steps/${position}`}
                  />
                )}
                {space.quiz_pending && (
                  <button
                    className="primary self-start"
                    disabled={isPending}
                    onClick={() => mutate({ study_mode: 'direct_test' })}
                  >
                    {t('继续本章测验', 'Resume chapter quiz')}
                  </button>
                )}
                {space.material_space && card.citation && !space.quiz_pending && !space.sprint && (
                  <QuestionEntry key={card.citation.document_id + '-' + card.citation.page}
                    space={space.id} citation={card.citation} topics={card.topics ?? []} />
                )}
                {space.material_space && !space.quiz_pending && !space.practice && !space.sprint && (
                  space.candidate_topics.includes(card.topic) ? (
                    <button
                      autoFocus
                      className="self-start"
                      disabled={isPending}
                      onClick={() => mutate({ practice: card.topic, round_token: space.id })}
                    >
                      {t('继续本页练习', 'Resume practice')}
                    </button>
                  ) : (
                    server && space.tutor_available && <Tutor key={card.topic} space={space} topic={card.topic} />
                  )
                )}
                {!isDesktop && !space.reading_only && !space.quiz_pending && !space.sprint && position < cards.length - 1 && (
                  <button className="self-start" disabled={isPending} onClick={() => mutate({ study_mode: 'direct_test' })}>
                    {t('直接开始本章测验', 'Start chapter quiz')} <ArrowRight aria-hidden />
                  </button>
                )}
                <nav className="om-card-footer" aria-label={t('讲解卡', 'Lesson cards')}>
                  <button
                    disabled={isPending || position === 0}
                    onClick={() => mutate({ position: position - 1 })}
                  >
                    <ArrowLeft aria-hidden />
                    {t('上一张', 'Previous')}
                  </button>
                  <div className="om-reading-progress">
                    <progress aria-label={t('阅读进度', 'Reading progress')} max={cards.length} value={position + 1} />
                    <span>{files.size > 1 && t('全章 · ', 'Chapter · ')}{t(`第 ${position + 1} / ${cards.length} 张`, `Card ${position + 1} of ${cards.length}`)}</span>
                  </div>
                  {position < cards.length - 1 ? (
                    <button
                      disabled={isPending}
                      className="primary"
                      onClick={() => mutate({ position: position + 1 })}
                    >
                      {t('下一张', 'Next')}
                      <ArrowRight aria-hidden />
                    </button>
                  ) : space.reading_only || space.quiz_pending ? (
                    <span className="eyebrow">{t('已到最后一张', 'Last card')}</span>
                  ) : (
                    <button
                      disabled={isPending}
                      className="primary"
                      onClick={() => mutate({ confirm_walkthrough: true })}
                    >
                      {t('学完本章，开始测验', 'Finish chapter and start quiz')}
                    </button>
                  )}
                </nav>
              </>
            )}
          </article>
        )}
        {!sourceRefresh && showReading && !space.quiz_pending && (
          <PersonalHistory space={space} pending={isPending} study={mutate} />
        )}
        {showTutor && (
          <div className="om-card">
            {expanded && <p className="om-muted-note">{t('追问位置', 'Ask about')} · {readingTitle(t, card!.citation!)}</p>}
            <Tutor space={space} prefill={prefill} configure={settings.configure} />
          </div>
        )}
        </div>
        </div>
      </ReaderPage>
    </section>
  )
}
