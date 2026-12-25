import { ArrowLeft, CalendarCheck, ChevronRight, Layers, ListChecks, NotebookText } from 'lucide-react'
import { server } from './storage'
import { useLanguage } from './language'
import type { StudyTask } from './studyNavigation'

export function StudyTools({ available, open, back }: {
  available: Record<StudyTask, boolean>
  open: (task: StudyTask) => void
  back: () => void
}) {
  const { t } = useLanguage()
  const toolsTitle = t('学习工具', 'Study tools')
  return (
    <section className="study-task" id="study-tools" aria-label={toolsTitle} tabIndex={-1}>
      <header>
        <button onClick={back}><ArrowLeft aria-hidden />{t('返回学习', 'Back to study')}</button>
        <h1>{toolsTitle}</h1>
      </header>
      <div className="study-tools-grid">
        {([
          ['study-summary', NotebookText, t('资料信息汇总', 'Study summary'),
            t('按大纲整理原文，制作复习播客。', 'Organize passages and make a review podcast.')],
          ['custom-quiz', ListChecks, t('按需组卷', 'Custom quiz'),
            t('选好章节、考点和题数，开始测验。', 'Pick chapters, topics and a question count.')],
          ['flashcards', Layers, t('生成闪卡', 'Create flashcards'),
            t('编辑问答卡和填空卡，导出到 Anki。', 'Edit prompts and answers, then export to Anki.')],
          ['study-plan', CalendarCheck, t('错题本与计划', 'Mistakes and plan'),
            server ? t('按日期复习，查看重做记录。', 'Review due questions and see retry history.')
              : t('重练错题，在看板和日历里安排复习。', 'Retry mistakes and plan reviews on a board or calendar.')],
        ] as const).map(([id, Icon, name, hint]) => available[id] && (
          <button key={id} aria-labelledby={id + '-name'} aria-describedby={id + '-hint'} onClick={() => open(id)}>
            <Icon aria-hidden />
            <strong id={id + '-name'}>{name}</strong>
            <span id={id + '-hint'}>{hint}</span>
            <ChevronRight aria-hidden />
          </button>
        ))}
      </div>
    </section>
  )
}
