import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArrowLeft, ArrowRight, CalendarClock, Circle, CircleCheck, CircleDashed, Download, Pencil, Plus, RotateCcw, X } from 'lucide-react'
import { saveFile } from './saveFile'
import { fileLabel } from './filePrivacy'
import { QuestionChoices } from './Quiz'
import { lessonText, practiceExplanation } from './lessonText'
import { request } from './api'
import { QuestionText } from './AnswerMarkdown'
import { server } from './storage'
import { useLanguage, type Translate } from './language'
import { Figures, locator } from './Reading'
import { ArchivedTaskError, lanes, type Lane, type PlanEdit, type Rating, type StudyPlan } from './planning'
import './planner.css'

type Save = (edit:PlanEdit, done?:()=>void)=>void
type Mistake = StudyPlan['mistakes'][number]
const reasonLabel = (m: Mistake, t: Translate) => ({
  assisted: t('看过提示或答案', 'Used help'), uncertain: t('蒙对待验', 'Guessed correctly'), wrong: t('答错', 'Incorrect'),
})[m.reason]
const ratings = (t:Translate) => ({
  again:t('再练','Again'), hard:t('有点难','Hard'), good:t('记得','Good'), easy:t('很容易','Easy'),
})

function Retry({space,entry,save,next,last}:{space:string;entry:Mistake; save:Save; next:()=>void; last:boolean}) {
  const {ui,t} = useLanguage()
  const [choice,setChoice] = useState('')
  const [graded,setGraded] = useState(false)
  const {question:q} = entry
  const lesson = lessonText(space,ui)
  return <form className="vf-retry">
    <p className="om-muted-note">{reasonLabel(entry,t)} · {t(`第 ${entry.history.length + (graded ? 0 : 1)} 次复习`,`Review ${entry.history.length + (graded ? 0 : 1)}`)}</p>
    <fieldset className="question" disabled={graded}>
      <legend><QuestionText text={lesson(q.prompt)}/></legend>
      {q.id.endsWith(':visual') && <Figures citation={q.citation}/>}
      <QuestionChoices question={q} lesson={lesson} selected={choice} pick={setChoice}/>
    </fieldset>
    {graded ? <>
      <div className="vf-feedback">
        <div className="vf-row justify-between" role="status">
          <strong>{choice === q.answer ? t('回答正确','Correct') : t('回答错误','Incorrect')}</strong>
          <span>{t('参考答案','Answer')} {q.answer}</span>
        </div>
        <p>{practiceExplanation(space, ui, q, q.explanation)}</p>
        <details><summary>{fileLabel(q.citation.document)} · {locator(t,q.citation)}</summary>
          <blockquote>{q.citation.passage}</blockquote>
        </details>
      </div>
      <div className="vf-row justify-between">
        <time>{t('下次复习','Next review')} {new Date(entry.due).toLocaleString(ui,{dateStyle:'medium',timeStyle:'short'})}</time>
        <button type="button" className="vf-action" onClick={next}>{last ? t('返回错题本','Back to mistakes') : t('下一题','Next question')}<ArrowRight aria-hidden/></button>
      </div>
    </> : <div>
      <p className="om-muted-note">{t('选好答案后，按记忆难度提交。','Choose an answer, then rate your recall to submit.')}</p>
      <div className="vf-ratings">{Object.entries(ratings(t)).map(([rating,label]) =>
        <button type="button" disabled={!choice} key={rating} onClick={() => save({
          kind:'review',id:entry.id,choice,rating:rating as Rating,
        },()=>setGraded(true))}>{label}</button>)}</div>
    </div>}
  </form>
}

function Book({data,save,start}:{data:StudyPlan;save:Save;start:(entries:Mistake[])=>void}) {
  const {ui,t} = useLanguage()
  const [filter,setFilter] = useState('all')
  const [conquered,setConquered] = useState(false)
  const [name,setName] = useState('')
  const options = <>
    <option value="">{t('未分类','Uncategorized')}</option>
    {data.categories.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
  </>
  const entries = data.mistakes.filter(m => m.conquered === conquered && (filter === 'all' || m.category === filter))
  return <>
    <div className="vf-book-tools">
      <div className="vf-row vf-filter">
        <button aria-pressed={!conquered} onClick={()=>setConquered(false)}>{t('复习中','Active')}</button>
        <button aria-pressed={conquered} onClick={()=>setConquered(true)}>{t('已攻克','Conquered')}</button>
        {!server && <select aria-label={t('筛选分类','Filter by category')} value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">{t('全部分类','All categories')}</option>{options}
        </select>}
      </div>
      {!server && <details className="vf-categories">
        <summary>{t('管理分类','Manage categories')}</summary>
        <form className="vf-row" onSubmit={e=>{
          e.preventDefault()
          save({kind:'category',value:name},()=>setName(''))
        }}>
          <input aria-label={t('新分类','New category')} placeholder={t('新分类','New category')}
            value={name} maxLength={240} onChange={e=>setName(e.target.value)}/>
          <button disabled={!name.trim()}>{t('添加分类','Add category')}</button>
        </form>
        {data.categories.map(c=><div className="vf-row" key={c.id}>{c.title}
          <button onClick={()=>save({kind:'removeCategory',id:c.id},()=>setFilter('all'))}>
            {t('移至未分类并删除分类','Unfile and delete category')}
          </button>
        </div>)}
      </details>}
    </div>
    {!entries.length ? <p className="vf-empty">{t('这里暂无错题。','No mistakes in this view.')}</p> :
      <ul>{entries.map(m=><li key={m.id} className="vf-entry">
        <div className="vf-row justify-between">
          <strong>{m.question.topic}</strong><span>{reasonLabel(m,t)}</span>
          {!conquered && <time dateTime={new Date(m.due).toISOString()}><span className="sr-only">{t('下次复习','Next review')} </span>{new Date(m.due).toLocaleString(ui,{dateStyle:'medium',timeStyle:'short'})}</time>}
        </div>
        <div><QuestionText text={m.question.prompt}/></div>
        <div className="vf-row">
          {!server && <select aria-label={t('题目分类','Category')} value={m.category}
            onChange={e=>save({kind:'file',id:m.id,value:e.target.value})}>{options}</select>}
          {!conquered && <button className="vf-action" onClick={()=>start([m])}><RotateCcw aria-hidden/>{t('重做','Retry')}</button>}
          <button onClick={()=>save({kind:'conquered',id:m.id,value:!conquered})}>
            {conquered ? t('恢复复习','Resume reviews') : t('标为已攻克','Mark conquered')}
          </button>
        </div>
        <details><summary>{t('复习记录','Review history')} ({m.history.length})</summary>
          <p>{t('原选项','First choice')} {m.choice}</p>
          {m.history.map(r=><p key={r.id}>{new Date(r.at).toLocaleString(ui)} · {r.choice} / {r.answer}
            {' · '}{ratings(t)[r.rating]} {r.guarded && t('同轮复习','Same session')}
            <br/>{t('下次','Next')} {new Date(r.due).toLocaleString(ui)}</p>)}
        </details>
      </li>)}</ul>}
    {entries.length > 0 && <p className="om-muted-note">{t('答对后仍会复习。标为已攻克可暂停复习，不改变掌握状态。',
      'Correct answers stay in review. Marking an item conquered pauses review without changing mastery.')}</p>}
  </>
}

export function Planner({space,queue,setQueue}:{space:string;queue:string[]|null|undefined;setQueue:(v:string[]|null)=>void}) {
  const open = queue !== null
  const {t} = useLanguage()
  const client = useQueryClient()
  const path = '/'+space+'/planning'
  const queryKey = ['planning',space,client.getQueryState(['space',space])!.dataUpdatedAt]
  const {data,error,refetch} = useQuery({queryKey, queryFn:()=>request<StudyPlan>(path),gcTime:0})
  const mutation = useMutation({
    mutationFn:(edit:PlanEdit)=>request<StudyPlan>(path,'PUT',edit),
    networkMode:'always', gcTime:0, onSuccess:plan=>{ client.setQueryData(queryKey,plan) },
    onError:async error=>{ if (error instanceof ArchivedTaskError) await refetch() },
  })
  const save:Save = (edit,done)=>mutation.mutate(edit,{onSuccess:done})
  const [view,setView] = useState<'book'|'board'|'calendar'>('book')
  const [now,setNow] = useState(Date.now)
  useEffect(()=>{
    const update = ()=>setNow(Date.now())
    const timer = setInterval(update,30000)
    window.addEventListener('focus',update)
    return ()=>{clearInterval(timer); window.removeEventListener('focus',update)}
  },[])
  useEffect(() => {
    if (queue === undefined && data) setQueue(data.mistakes.filter(m => !m.conquered && m.due <= now).map(m => m.id))
  }, [queue, data, now, setQueue])
  const title = t('复习与计划','Review and planning')
  if (error) return <div className="vf-row" role="alert">
    {t('暂时无法读取计划。','Could not load your plan.')}
    <button onClick={()=>void refetch()}>{t('重试','Try again')}</button>
    {open && <button onClick={()=>setQueue(null)}>{t('关闭计划','Close plan')}</button>}
  </div>
  if (!data || queue === undefined) return open && <p role="status">{t('读取中','Loading')}</p>
  const due = data.mistakes.filter(m=>!m.conquered && m.due <= now)
  const dueLabel = t(`今日到期 ${due.length} 题`,`Due today · ${due.length}`)
  if (!open && !due.length) return null
  function start(entries:Mistake[]) {
    setView('book')
    setQueue(entries.map(m=>m.id))
  }
  const current = open && data.mistakes.find(m=>m.id === queue[0] && !m.conquered)
  return <section id="study-plan" className="vf-plan" aria-label={title} tabIndex={-1}>
    {open && <div className="vf-row vf-plan-heading">
      <h1>{current ? current.reason === 'wrong' ? t('错题重练','Retry mistakes') : t('独立复习', 'Review independently') : title}</h1>
      {!current && !due.length && <span>{dueLabel}</span>}
      <button aria-label={t('关闭计划','Close plan')} onClick={()=>setQueue(null)}><X aria-hidden/></button>
    </div>}
    {!current && due.length > 0 && <div className="vf-row vf-due">
      <CalendarClock aria-hidden/>
      <strong>{dueLabel}</strong>
      <button className="primary" disabled={mutation.isPending} onClick={()=>start(due)}>{t('开始复习','Start review')}<ArrowRight aria-hidden/></button>
    </div>}
    {open && <fieldset disabled={mutation.isPending} className="grid min-w-0 gap-3">
      {mutation.error && <p role="alert">{mutation.error instanceof ArchivedTaskError
        ? t('这项任务已归档，请先恢复再移列。','This task is archived. Restore it before moving it.')
        : t('未能保存更改，请重试。','Could not save your changes. Try again.')}</p>}
      {current ? <Retry key={current.id} space={space} entry={current} save={save} next={()=>setQueue(queue.slice(1))} last={queue.length === 1}/>
        : <>
          <nav className="vf-row" aria-label={title}>
            <button aria-pressed={view==='book'} onClick={()=>setView('book')}>{t('错题本','Mistakes')}</button>
            {!server && <button aria-pressed={view==='board'} onClick={()=>setView('board')}>{t('看板','Board')}</button>}
            <button aria-pressed={view==='calendar'} onClick={()=>setView('calendar')}>{t('日历','Calendar')}</button>
          </nav>
          {view === 'book' ? <Book data={data} save={save} start={start}/> :
            view === 'board' ? <Board data={data} save={save}/> :
              <Calendar data={data} reload={async()=>(await refetch({throwOnError:true})).data!} start={start}/>}
        </>}
    </fieldset>}
  </section>
}

function dateKey(at:number) {
  const local = new Date(at)
  return new Date(at-local.getTimezoneOffset()*60000).toISOString().slice(0,10)
}

type Entry = {id:string; date:string; title:string; review?:Mistake}

function calendarEntries(data:StudyPlan, t:Translate):Entry[] {
  return [
    ...data.tasks.filter(task=>!task.archived).map(({id,date,title})=>({id:'task-'+id,date,title})),
    ...data.mistakes.filter(m=>!m.conquered).map(review=>({
      id:'review-'+review.id, date:dateKey(review.due), review, title:t('复习','Review')+' · '+review.question.topic,
    })),
  ].sort((a,b)=>a.date.localeCompare(b.date))
}

function iCalendar(entries:Entry[]) {
  const encoder = new TextEncoder()
  const utc = (at:number)=>new Date(at).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')
  const stamp = 'DTSTAMP:'+utc(Date.now())
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//VeraFolio//Study Plan//EN','CALSCALE:GREGORIAN']
  for (const {id,date,title,review} of entries) {
    lines.push('BEGIN:VEVENT','UID:'+id+'@verafolio.local',stamp)
    if (review) lines.push('DTSTART:'+utc(review.due))
    else {
      const end = new Date(Date.parse(date)+86400000).toISOString().slice(0,10)
      lines.push('DTSTART;VALUE=DATE:'+date.replaceAll('-',''),'DTEND;VALUE=DATE:'+end.replaceAll('-',''))
    }
    const text = title.replace(/[\\;,]/g,'\\$&').replace(/\r\n?|\n/g,'\\n')
    let line = 'SUMMARY:', size = line.length
    for (const char of text) {
      const bytes = encoder.encode(char).length
      if (size+bytes > 75) {
        lines.push(line)
        line = ' '
        size = 1
      }
      line += char
      size += bytes
    }
    lines.push(line,'END:VEVENT')
  }
  return encoder.encode([...lines,'END:VCALENDAR',''].join('\r\n'))
}

class PlanChangedError extends Error {}

function Calendar({data,reload,start}:{data:StudyPlan;reload:()=>Promise<StudyPlan>;start:(entries:Mistake[])=>void}) {
  const {t,ui} = useLanguage()
  const entries = calendarEntries(data,t)
  const days:Record<string,Entry[]> = {}
  for (const entry of entries) (days[entry.date] ??= []).push(entry)
  const download = useMutation({
    networkMode:'always',gcTime:0,
    mutationFn:async()=>{
      const current = calendarEntries(await reload(),t)
      if (JSON.stringify(current)!==JSON.stringify(entries)) throw new PlanChangedError()
      await saveFile('verafolio.ics',iCalendar(current),'text/calendar;charset=utf-8')
    },
  })
  if (!entries.length && !download.error) return <p className="vf-empty">{t('暂无任务或复习安排。','No scheduled tasks or reviews.')}</p>
  return <>
    {download.error && <p role="alert">{download.error instanceof PlanChangedError
      ? t('计划已变化，请核对更新后的日历再导出。','Plan changed. Check the updated calendar before exporting.')
      : t('日历导出失败，请重试。','Could not export the calendar. Try again.')}</p>}
    {Object.entries(days).map(([date,items],index)=>
      <section key={date} className="vf-agenda">
        <div className="vf-row justify-between">
          <h3><time dateTime={date}>{new Date(date).toLocaleDateString(ui,{dateStyle:'full',timeZone:'UTC'})}</time></h3>
          {index===0 && <button disabled={download.isPending} onClick={()=>download.mutate()}>
            <Download aria-hidden/>{t('导出日历','Export calendar')}
          </button>}
        </div>
        <ul>{items.map(({id,title,review})=><li key={id}>
          <span>{review ? new Date(review.due).toLocaleTimeString(ui,{timeStyle:'short'}) : t('全天','All day')}</span>
          <strong>{title}</strong>
          {review && <button onClick={()=>start([review])}>{t('重做','Retry')}</button>}
        </li>)}</ul>
      </section>)}
    {entries.length > 0 && <p className="om-muted-note">{t('日历不含已归档任务和已攻克的题。','The calendar excludes archived tasks and conquered questions.')}</p>}
  </>
}

type Task = StudyPlan['tasks'][number]

function TaskForm({save,editing}:{save:Save;editing?:{task:Task;finish:()=>void}}) {
  const {t} = useLanguage()
  const [name,setName] = useState(editing?.task.title ?? '')
  const [date,setDate] = useState(()=>editing?.task.date ?? dateKey(Date.now()))
  return <form className="vf-row vf-task-form" aria-label={editing ? t('编辑任务','Edit task') : t('新建任务','New task')} onSubmit={e=>{
    e.preventDefault()
    save({kind:'task',id:editing?.task.id,value:name,date},editing ? editing.finish : ()=>setName(''))
  }}>
    <input value={name} onChange={e=>setName(e.target.value)} autoFocus={!!editing}
      aria-label={t('任务名称','Task title')} placeholder={t('任务名称','Task title')} required maxLength={240}/>
    <input type="date" required aria-label={t('截止日期','Due date')} value={date}
      onChange={e=>setDate(e.target.value)} min="0001-01-01" max="9999-12-30"/>
    <button className="vf-action" disabled={!name.trim()}>
      {editing ? t('保存','Save') : <><Plus aria-hidden/>{t('添加任务','Add task')}</>}
    </button>
    {editing && <button type="button" onClick={editing.finish}>{t('取消','Cancel')}</button>}
  </form>
}

function Board({data,save}:{data:StudyPlan;save:Save}) {
  const {t} = useLanguage()
  const [editingId,setEditing] = useState<string>()
  const editing = data.tasks.find(task=>task.id===editingId && !task.archived)
  const [focus,setFocus] = useState<string>()
  useEffect(()=>{
    if (focus) {
      document.getElementById(focus)!.focus()
      setFocus(undefined)
    }
  },[focus])
  const labels = {todo:t('待办','To do'),doing:t('进行中','In progress'),done:t('已完成','Done')}
  const icons = {todo:Circle,doing:CircleDashed,done:CircleCheck}
  const archived = data.tasks.filter(task=>task.archived)
  return <>
    <TaskForm save={save}/>
    <div className="vf-board">{lanes.map((lane,i)=>{
      const cards = data.tasks.filter(task=>!task.archived && task.lane === lane)
      const Icon = icons[lane]
      return <section key={lane} aria-label={labels[lane]}>
        <h3><Icon aria-hidden/>{labels[lane]} <span>{cards.length}</span></h3>
        {cards.map(task=>{
          const {id,title,date} = task
          const move = (value:Lane | 1 | -1)=>save({kind:'lane',id,value},()=>setFocus(id))
          return <div key={id} id={id} role="group" aria-label={title} tabIndex={editing===task ? -1 : 0}
            aria-keyshortcuts={editing===task ? undefined : 'ArrowLeft ArrowRight'} onKeyDown={e=>{
              if (e.target !== e.currentTarget) return
              if (e.key==='ArrowRight') move(1)
              else if (e.key==='ArrowLeft') move(-1)
              else return
              e.preventDefault()
            }}>
            {editing===task ? <TaskForm save={save} editing={{task,finish:()=>{
              setEditing(undefined)
              setFocus(id)
            }}}/> : <>
              <strong>{title}</strong>
              <div className="vf-row vf-task-actions">
                <time dateTime={date}>{date}</time>
                {i>0 && <button aria-label={labels[lanes[i-1]]} title={labels[lanes[i-1]]} onClick={()=>move(lanes[i-1])}><ArrowLeft aria-hidden/></button>}
                {i<2 && <button aria-label={labels[lanes[i+1]]} title={labels[lanes[i+1]]} onClick={()=>move(lanes[i+1])}><ArrowRight aria-hidden/></button>}
                <button aria-label={t('编辑任务','Edit task')} disabled={!!editing} onClick={()=>setEditing(id)}><Pencil aria-hidden/></button>
                <button aria-label={t('归档','Archive')} onClick={()=>save({kind:'archived',id,value:true})}><Archive aria-hidden/></button>
              </div>
              <small>{t('按左右方向键移列。','Use the left or right arrow key to move.')}</small>
            </>}
          </div>
        })}
      </section>
    })}</div>
    <details><summary>{t('已归档任务','Archived tasks')} ({archived.length})</summary>
      {archived.map(task=><div key={task.id} className="vf-row vf-archive">
        <strong>{task.title}</strong>{labels[task.lane]}
        <button onClick={()=>save({kind:'archived',id:task.id,value:false},()=>setFocus(task.id))}>
          {t('恢复','Restore')}
        </button>
      </div>)}
    </details>
  </>
}
