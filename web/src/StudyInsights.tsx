import { curriculum } from './curriculum.ts'
import { ExecutionTraceDiagram } from './ExecutionTraceDiagram'
import { BookOpen, ChevronDown } from 'lucide-react'
import { Connection } from './Connection'
import { server } from './storage'
import { KnowledgeFrontier } from './ResearchPanel'
import { CitedPage, Figures, locator } from './Reading'
import { Selectable } from './Selection'
import { ResultsLedger } from './Results'
import { sprintReason } from './Sprint'
import { Insights } from './Insights'
import { Consent } from './Tutor'
import { MemoryEditor } from './LearnerMemory'
import type { StudySession } from './StudyShell'

export function StudyInsights({ shared, insights: pane }: Pick<StudySession, 'shared' | 'insights'>) {
  const { t, ui, space, lesson, isDesktop, isPending, mutate, sourceRefresh, setMobilePane } = shared
  const {
    quizDock, setSheetHost, rightTabs, rightTabRefs, rightTab, setRightTab, onTabKeyDown, stageKey,
    citation, settings, review, card, sourceNote, diagram, result, showSources, mobilePane,
    focusSummary, setFocusSummary, jumpToCenter, showPracticeQueue, deferred, readingMaterials,
    position, cards, sources, setPreviewHost, backendBadge, setSyncHost,
  } = pane
  return (
    <aside key="right" id="om-pane-right" className="om-pane-right" aria-label={t('解析与进度', 'Insights')}>
      {quizDock && <div ref={setSheetHost} className="om-quiz-sheet-host" />}
      <div className="om-right-tabs" role="tablist" aria-label={t('右栏功能切换', 'Review tabs')}>
        {rightTabs.map((tab, idx) => (
          <button
            key={tab.id}
            ref={(el) => {
              rightTabRefs.current[idx] = el
            }}
            id={'om-rtab-' + tab.id}
            type="button"
            role="tab"
            className="om-right-tab"
            tabIndex={rightTab === tab.id ? 0 : -1}
            aria-selected={rightTab === tab.id}
            aria-controls={'om-rpanel-' + tab.id}
            onClick={() => setRightTab(tab.id)}
            onKeyDown={(e) => onTabKeyDown(e, idx)}
          >
            {t(tab.label[0], tab.label[1])}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id="om-rpanel-evidence"
        aria-labelledby="om-rtab-evidence"
        hidden={rightTab !== 'evidence'}
        tabIndex={0}
        className="om-right-body"
      >
        {stageKey === 'draft' ? (
          <p className="om-muted-note">{t('交卷后可查看原文和解析。', 'Sources and explanations are available after submission.')}</p>
        ) : space.quiz_pending ? (
          <div className="om-panel-card">
            <span className="om-section-title">{t('统测尚未交卷', 'Quiz pending')}</span>
            <p className="om-muted-note">{t('交卷前暂不展示原文、解析与交互图示。', 'Sources, explanations and diagrams are hidden until submission.')}</p>
          </div>
        ) : (
          <>
            {citation && citation.passage.trim() && <Insights
              configure={settings.configure}
              key={[space.id, citation.document_id, citation.page, space.position, review?.path, space.conflict?.active].join(':')}
              citation={citation} topicIndex={review || space.material_space ? 0 : space.position + 1}
              topic={review || space.material_space ? '' : card!.topic}
            />}
            {citation && (
              <details key={space.position + ':' + review?.path} ref={sourceNote} className="om-citation">
                <summary>
                  <BookOpen aria-hidden />
                  {t('查看原文出处', 'View source')} · {t(`第 ${citation.page} 页`, `Page ${citation.page}`)}
                  <ChevronDown aria-hidden />
                </summary>
                <p className="om-muted-note">{citation.document_id ? citation.document : lesson(citation.document)}</p>
                <Selectable citation={citation}>
                  <blockquote className="om-cite-quote">
                    <CitedPage citation={citation} />
                  </blockquote>
                </Selectable>
                <Figures citation={citation} />
              </details>
            )}
            {curriculum && diagram && <curriculum.Panel key={space.position}
              diagram={diagram} visible={rightTab === 'evidence'} active={space.conflict?.active} />}
            <ExecutionTraceDiagram key={space.id} space={space.id} />
            {!citation && !diagram && (review?.quiz === 'media' || result || space.practice) && (
              <div className="om-panel-card">
                <span className="om-section-title">{t('原文出处', 'Citation')}</span>
                <p className="om-muted-note">
                  {review?.quiz === 'media'
                    ? t('选择字幕或笔记可定位到对应时间。', 'Select a caption or note to jump to its timestamp.')
                    : result
                      ? t('可在逐题回顾中点击「回到原文」查看各题出处。', 'Choose “View source” when reviewing an answer to see its citation.')
                      : t('提交本题后可在练习卡内查看原文出处。', 'Submit your answer to see its citation.')}
                </p>
              </div>
            )}
          </>
        )}
      </div>

      <div
        role="tabpanel"
        id="om-rpanel-ledger"
        aria-labelledby="om-rtab-ledger"
        hidden={rightTab !== 'ledger'}
        tabIndex={0}
        className="om-right-body"
      >
        {space.conflict && showSources && !result && !sourceRefresh && (
          <div className="om-panel-card om-conflict-notice" role={space.conflict.active ? undefined : 'alert'}>
            <div className="om-section-header">
              <span className="om-section-title">{t('教材约定冲突', 'Textbook conventions conflict')}</span>
              <span className={space.conflict.active ? 'om-badge om-badge-ok' : 'om-badge om-badge-err'}>
                {space.conflict.active ? t('约定已生效', 'Convention applied') : t('相关考点暂停计分', 'Scoring paused for affected topics')}
              </span>
            </div>
            <p className="om-muted-note">
              {space.conflict.active
                ? t('涉及 rear 的题目按生效约定判分。', 'Questions about rear use the active convention.')
                : t('各资料对 rear 的定义不一致。确认生效约定后恢复计分。', 'Sources disagree on the definition of rear. Choose a convention to resume scoring.')}
            </p>
          </div>
        )}
        {sourceRefresh ? null : stageKey === 'draft' ? (
          <div className="om-panel-card">
            <span className="om-section-title">{t('掌握进度', 'Mastery')}</span>
            <p className="om-muted-note">
              {t('交卷后，系统将重放作答记录，更新考点掌握状态与补弱队列。', 'After submission, your attempts update topic mastery and the review queue.')}
            </p>
          </div>
        ) : result ? (
          <ResultsLedger
            space={space}
            result={result}
            pending={isPending}
            study={mutate}
            showPreview={!isDesktop && mobilePane === 'right' && rightTab === 'ledger'}
            autoFocusSummary={focusSummary}
            onSummaryFocused={() => setFocusSummary(false)}
            onJumpToCenter={jumpToCenter}
          />
        ) : showPracticeQueue ? (
          <nav className="om-panel-card om-practice-queue" aria-label={t('单题练习', 'Single-question practice')}>
            <h2>{space.sprint ? t('冲刺队列', 'Sprint queue') : t('本章练习', 'Chapter practice')}</h2>
            {(space.sprint?.covered ?? space.recommendations).map(({ topic, minutes, reason }) => (
              <button
                className="flex-col items-start text-left"
                key={topic}
                disabled={isPending || space.sprint_done.includes(topic)}
                aria-label={t('练习 · ', 'Practice · ') + lesson(topic)}
                onClick={() => {
                  setMobilePane('center')
                  mutate({ practice: topic, round_token: space.practice?.round_token ?? space.id })
                }}
              >
                <span>
                  {lesson(topic)} · {minutes} {t('分钟', 'min')}
                </span>
                <small className="text-[var(--ink-muted)]">
                  {space.sprint_done.includes(topic) ? t('已记录', 'Recorded') : sprintReason(reason, ui)}
                </small>
              </button>
            ))}
            {space.candidate_topics.map((topic) => (
              <button
                key={topic}
                disabled={isPending}
                onClick={() => {
                  setMobilePane('center')
                  mutate({ practice: topic, round_token: space.id })
                }}
              >
                {t('AI 变式 ·', 'AI variant ·')} {lesson(topic)}
              </button>
            ))}
            {space.sprint && space.sprint.review_minutes > 0 && (
              <p className="om-muted-note">{t(`留 ${space.sprint.review_minutes} 分钟复盘。`, `Save ${space.sprint.review_minutes} min for review.`)}</p>
            )}
            {deferred}
          </nav>
        ) : card?.citation && readingMaterials ? (
          <section className="om-panel-card" aria-label={t('学习记录', 'Study history')}>
            <h2>{t('学习记录', 'Study history')}</h2>
            <strong>
              {card.citation.document} · {locator(t, card.citation)}
            </strong>
            <p className="om-muted-note">
              {t('阅读位置 ·', 'Reading position ·')} {t(`第 ${position + 1} / ${cards.length} 张`, `Card ${position + 1} of ${cards.length}`)}
            </p>
            {!space.practice && space.reading_only && <p className="om-muted-note">{t('待补题 · 阅读原文不计入独立复测。', 'Questions needed. Reading the source does not count as an independent retest.')}</p>}
            {!space.reading_only && <p className="om-muted-note">{t('本章已有题目，可选择「直接测」或「逐题练」。', 'Questions available. Choose Quiz now or Practice.')}</p>}
            {deferred}
          </section>
        ) : (
          <div className="om-panel-card">
            <div className="om-section-header">
              <span className="om-section-title">{t('掌握进度', 'Mastery')}</span>
              <span className="om-badge">{t('待测验', 'Quiz pending')}</span>
            </div>
            <p className="om-muted-note">
              {t('交卷后，系统根据有效作答、提示使用情况和题目异议计算考点掌握状态。', 'After submission, mastery reflects valid attempts, hints and disputes.')}
            </p>
            {!space.reading_only && (
              <button
                className="primary self-start"
                disabled={isPending}
                onClick={() => {
                  setMobilePane('center')
                  mutate({ study_mode: 'direct_test' })
                }}
              >
                {t('直接开始本章测验', 'Start chapter quiz')}
              </button>
            )}
          </div>
        )}
        {!space.quiz_pending && !sourceRefresh && !space.practice && space.cards.length>0 &&
          <KnowledgeFrontier space={space.id} key={JSON.stringify([space.id,space.coverage,sources,space.personal_summary?.mastery])}/>}
      </div>

      <div
        role="tabpanel"
        id="om-rpanel-privacy"
        aria-labelledby="om-rtab-privacy"
        hidden={rightTab !== 'privacy'}
        tabIndex={0}
        className="om-right-body"
      >
        {!server && rightTab === 'privacy' && !sourceRefresh && <MemoryEditor space={space} />}
        <Consent space={space} />
        {rightTab === 'privacy' && <div ref={setPreviewHost} className="contents" />}
        <section className="om-panel-card" aria-label={t('后端连接与同步', 'Connection and sync')}>
          <div className="om-section-header">
            <span className="om-section-title">{t('后端连接与同步', 'Connection and sync')}</span>
            <span className={backendBadge.tone}>{backendBadge.label}</span>
          </div>
          {rightTab === 'privacy' && <div ref={setSyncHost} className="contents" />}
          <Connection />
        </section>
      </div>
    </aside>
  )
}
