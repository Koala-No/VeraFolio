import { useRef } from 'react'
import { Combobox, Popover } from './Popover'
import { lessonText } from './lessonText'
import { ChevronsLeft, ChevronsRight, ChevronDown, ChevronUp, Ellipsis, PanelRight, Plus, X, Zap } from 'lucide-react'
import { server, webOrigin } from './storage'
import { ScopeDropdown } from './ReadingNavigation'
import { packs } from './packs/domain'
import { Sprint, SprintClock } from './Sprint'
import { Brand } from './Brand'
import { ScopeEditor, SpaceCreateForm } from './SpaceForms'
import type { StudySession } from './StudyShell'

export function StudyTopbar({ shared, topbar: pane }: Pick<StudySession, 'shared' | 'topbar'>) {
  const { t, ui, space, lesson, isDesktop, isPending, mutate, sourceRefresh, setMobilePane } = shared
  const {
    backendBadge, modes, creatingSpace, creating, toggleTopPanel, leftCollapsed, setLeftCollapsed,
    navigate, catalog, moreActions, activeTopPanel, setActiveTopPanel, scopeOpen, scopeButton,
    coveredUnits, coverageEntries, readingNavigation, reviewedIndex, position, files,
    sprintOpen, card, sprintBarRef, rightCollapsed, setRightCollapsed, sources,
  } = pane
  const createButton = useRef<HTMLButtonElement>(null)
  const sprintButton = useRef<HTMLButtonElement>(null)
  const dismiss = () => setActiveTopPanel(null)
  const title = space.subject + ' · ' + lesson(space.chapter)
  const status = <span className={'om-sync-badge ' + backendBadge.tone} aria-live="polite">{backendBadge.label}</span>
  const syncFailed = backendBadge.tone === 'om-badge om-badge-err'
  const modePicker = (
    <div className="om-segmented" role="group" aria-label={t('学习模式', 'Study mode')}>
      {modes.map(([mode, label]) => (
        <button
          type="button"
          key={mode}
          aria-label={label}
          aria-pressed={mode === space.study_mode}
          disabled={isPending || !!space.sprint || (space.material_space && space.quiz_pending && mode !== 'direct_test')}
          onClick={() => {
            setMobilePane('center')
            mutate({ study_mode: mode })
          }}
        >
          {label}
        </button>
      ))}
    </div>
  )
  const addLabel = creatingSpace ? t('取消新建', 'Cancel creation') : t('新建空间', 'New space')
  const addSpace = (
    <button
      type="button"
      className="om-space-add" ref={createButton}
      aria-label={addLabel}
      title={addLabel}
      disabled={creating}
      aria-expanded={creatingSpace}
      onClick={() => toggleTopPanel('create')}
    >
      {creatingSpace ? <X aria-hidden /> : <Plus aria-hidden />}
      {!isDesktop && addLabel}
    </button>
  )
  const spaceBar = (
    <div className="om-topbar-left">
      <div className="om-home-row">
        <Brand back />
        <button
          type="button"
          className="om-icon-btn om-desktop-only"
          aria-label={t('折叠左栏', 'Toggle sources')}
          aria-expanded={!leftCollapsed}
          aria-controls="om-pane-left"
          title={t('折叠/展开左栏 (Ctrl+B)', 'Toggle sources (Ctrl+B)')}
          onClick={() => setLeftCollapsed((v) => !v)}
        >
          {leftCollapsed ? <ChevronsRight aria-hidden /> : <ChevronsLeft aria-hidden />}
        </button>
      </div>
      <div className="om-space-wrap">
        <Combobox className="om-space-select" aria-label={t('切换学习空间','Switch space')} title={title}
          disabled={creating} value={space.id} onChange={spaceId => void navigate({ to:'/space/$spaceId', params:{spaceId} })}
          options={catalog.map(item => ({
            value:item.id,
            label:(item.id === space.id && space.domain.pack ? t(...packs.get(space.domain.pack)!.name)+' · ' : '') +
              item.subject+' · '+lessonText(item.id,ui)(item.chapter),
          }))} />
        {!isDesktop ? (
          <button
            ref={moreActions}
            className="om-icon-btn"
            aria-label={t('更多学习操作', 'More study actions')}
            aria-expanded={!!activeTopPanel}
            aria-controls="om-study-actions"
            onClick={() => setActiveTopPanel(activeTopPanel ? null : 'actions')}
          >
            {activeTopPanel ? <X aria-hidden /> : <Ellipsis aria-hidden />}
          </button>
        ) : addSpace}
      </div>
    </div>
  )
  const actions = (
    <div className={isDesktop ? 'om-topbar-row' : 'om-study-actions'}>
      {!isDesktop && modePicker}
      <div className="om-topbar-center">
        <button
          type="button"
          className="om-scope-trigger"
          ref={scopeButton}
          aria-controls={scopeOpen ? 'om-scope-panel' : undefined}
          disabled={creating}
          aria-expanded={scopeOpen}
          onClick={() => toggleTopPanel('scope')}
        >
          <span className="om-scope-label">{t('当前范围', 'Scope')}</span>
          <span className="sr-only">
            {space.subject} · {lesson(space.chapter)}
          </span>
          <span className="om-scope-count">
            {coveredUnits}/{coverageEntries.length} <span>{t('单元', coverageEntries.length === 1 ? 'unit' : 'units')}</span>
          </span>
          {space.sprint && (
            <span className="om-badge om-badge-warn">
              {space.sprint.brief
                ? t('单卡', 'One card')
                : space.sprint.minutes
                  ? space.sprint.minutes + t(' 分钟', ' min')
                  : t('冲刺', 'Sprint')}
            </span>
          )}
          {scopeOpen ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
        </button>
      </div>

      {scopeOpen && (
        <ScopeDropdown {...readingNavigation} trigger={scopeButton} position={reviewedIndex ?? position} files={files}
          dismiss={() => setActiveTopPanel(panel => panel === 'scope' ? (isDesktop ? null : 'actions') : panel)}>
          {space.quiz_pending && <p className="om-muted-note">{t('交卷后可切换资料和调整范围。', 'Submit the quiz to switch documents or edit the scope.')}</p>}
          <ul className="om-coverage" aria-label={t('学科覆盖范围', 'Subject coverage')}>
            {coverageEntries.map(([name, chapters]) => {
              const count = chapters.filter((c) => space.available_chapters?.includes(c)).length
              const complete = count > 0 && count === chapters.length
              return (
                <li key={name} className={complete ? 'included' : ''}>
                  <span className="shrink-0">
                    {complete ? t('已覆盖', 'Covered') : count ? t('部分覆盖', 'Partial') : t('未覆盖', 'Uncovered')}
                  </span>
                  <span>
                    {lesson(name)}
                    {chapters.length ? ' · ' + chapters.map(lesson).join(t('、', ', ')) : ''}
                  </span>
                </li>
              )
            })}
          </ul>
          {!space.sprint && !space.quiz_pending && (
            <ScopeEditor
              key={JSON.stringify(space.coverage)}
              space={space}
              pending={isPending}
              study={mutate}
            />
          )}
        </ScopeDropdown>
      )}

      <div className="om-topbar-right">
        {isDesktop && modePicker}
        <button
          type="button"
          className="om-sprint-btn" ref={sprintButton}
          title={t('10 分钟冲刺', '10 min sprint')}
          aria-pressed={!!space.sprint || sprintOpen}
          disabled={creating || isPending || (space.material_space && space.quiz_pending)}
          onClick={() => {
            if (space.sprint) {
              setActiveTopPanel(null)
              setMobilePane('center')
              sprintBarRef.current?.focus()
              sprintBarRef.current?.scrollIntoView({ block: 'nearest' })
            } else {
              toggleTopPanel('sprint')
            }
          }}
        >
          <Zap aria-hidden />
          <span className="om-sprint-label">
            {space.sprint
              ? space.sprint.brief
                ? t('冲刺中 · 单卡', 'Sprint · One card')
                : space.sprint.minutes
                  ? t('冲刺中 · ', 'Sprint · ') + space.sprint.minutes + t(' 分钟', ' min')
                  : t('冲刺中', 'In sprint')
              : t('10 分钟冲刺', '10 min sprint')}
          </span>
        </button>
        {!isDesktop && addSpace}
        {!isDesktop && <span className="om-current-space">{title}</span>}
        {(isDesktop ? syncFailed || !server || server !== webOrigin : !syncFailed) && status}
        <button
          type="button"
          className="om-icon-btn om-desktop-only"
          aria-label={t('折叠右栏', 'Toggle review')}
          aria-expanded={!rightCollapsed}
          aria-controls="om-pane-right"
          title={t('折叠/展开右栏 (Ctrl+J)', 'Toggle review (Ctrl+J)')}
          onClick={() => setRightCollapsed((v) => !v)}
        >
          <PanelRight aria-hidden />
        </button>
      </div>
    </div>
  )
  return (
    <div className="om-topbar-wrap" onKeyDown={event => {
      if (activeTopPanel && (!isDesktop || scopeOpen) && event.key === 'Escape') {
        setActiveTopPanel(null)
        const button = isDesktop ? scopeButton : moreActions
        button.current!.focus({ preventScroll: true })
      }
    }}>
      <div className="om-topbar">
        {isDesktop && spaceBar}
        <header className="om-topbar-banner">
          {!isDesktop && spaceBar}
          {!isDesktop && syncFailed && <div className="om-sync-error">{status}</div>}
          {isDesktop ? actions : activeTopPanel && (
            <Popover id="om-study-actions" className="vf-actions-menu" anchor={moreActions} align="end" onDismiss={dismiss}>
              {actions}
            </Popover>
          )}
        </header>
      </div>

      {creatingSpace && (
        <Popover anchor={createButton} onDismiss={dismiss} className="vf-create-space" role="region" aria-label={t('新建学习空间', 'Create a space')}>
          <SpaceCreateForm onCancel={dismiss} />
        </Popover>
      )}

      {space.sprint ? (
        <section className="om-sprint-active" aria-label={t('冲刺状态', 'Sprint status')} ref={sprintBarRef} tabIndex={-1}>
          <div className="om-sprint-active-meta">
            <strong>
              {space.sprint.brief
                ? t('单卡练习', 'One card')
                : space.sprint.minutes
                  ? t('冲刺中 · ', 'Sprint · ') + space.sprint.minutes + t(' 分钟', ' min')
                  : t('按优先级冲刺', 'Priority sprint')}
            </strong>
            {space.sprint.minutes && <SprintClock space={space} />}
            <span>{t('原进度已保留，时间到后不会自动交卷。', 'Progress saved. The timer will not submit your work.')}</span>
          </div>
          <button
            disabled={isPending}
            onClick={() => {
              setMobilePane('center')
              mutate({ end_sprint: true })
            }}
          >
            {t('退出冲刺', 'Exit sprint')}
          </button>
        </section>
      ) : (
        sprintOpen && !sourceRefresh && (
          <Popover anchor={sprintButton} onDismiss={dismiss} align="end" className="vf-sprint-menu">
            {space.reading_only && !card ? <>
              <p>{t('导入资料后即可开始冲刺。', 'Import study materials to begin a sprint.')}</p>
              <button onClick={() => {
                dismiss()
                setMobilePane('left')
                setLeftCollapsed(false)
                document.querySelector<HTMLButtonElement>('.om-import')!.click()
              }}>{t('导入资料', 'Import materials')}</button>
            </> : <Sprint
                key={JSON.stringify([space.coverage, sources])}
                space={space}
                study={(action) => {
                  if ('start_sprint' in action) setMobilePane('center')
                  mutate(action)
                }}
                pending={isPending}
              />}
          </Popover>
        )
      )}
    </div>
  )
}
