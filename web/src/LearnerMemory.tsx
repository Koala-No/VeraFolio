import { fieldRadius } from './fieldRadius'
import { lessonText } from './lessonText'
import { preferenceKey } from './persistence'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, Bell, Brain, ChevronRight, FilePenLine, History, X } from 'lucide-react'
import { request, type Workbench } from './api'
import { useLanguage } from './language'
import { proactiveBrief } from './ledger'
import { MemoryGraph } from './MemoryGraph'
import type { LearnerMemory } from './memory'
import './memory.css'

const preference = preferenceKey('briefs')

function subscribe(update:()=>void) {
  window.addEventListener(preference,update)
  window.addEventListener('storage',update)
  return () => {
    window.removeEventListener(preference,update)
    window.removeEventListener('storage',update)
  }
}

function useMemory(id:string, editor:boolean) {
  const enabled = useSyncExternalStore(subscribe, () => localStorage.getItem(preference) === 'on')
  const client = useQueryClient()
  const revision = client.getQueryState(['space',id])!.dataUpdateCount
  const path = '/' + id + '/memory'
  const query = useQuery({
    queryKey:['memory',id,revision], queryFn:() => request<LearnerMemory>(path),
    enabled:editor || enabled, gcTime:0, networkMode:'always', staleTime:Infinity,
  })
  return {enabled, path, client, ...query}
}

export function MemoryEditor({space}:{space:Workbench}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const {enabled,path,client,data,error} = useMemory(space.id,true)
  const prefix = useId()
  const history = useRef<HTMLDetailsElement>(null)
  const save = useMutation({
    networkMode:'always', gcTime:0,
    mutationFn:(change:{markdown:string}|{muted:boolean}) => request(path,'PUT',change),
    onSuccess:() => client.invalidateQueries({queryKey:['memory']}),
  })
  if (error) return <p role="alert">{t('读取学习记忆失败，请重试。','Could not load memory. Try again.')}</p>
  if (!data) return null
  const {profile,traces,facts} = data
  const byId = new Map(traces.map(a => [a.id,a]))
  const recent = facts.slice().reverse()
  const uncertain = recent.find(f=>f.uncertain > 0)
  const focus = uncertain?.attempts.map(id=>byId.get(id)!).find(a=>a.confidence === 'uncertain')
  const surface = {quiz:t('测验','Quiz'), practice:t('变式练习','Practice'), visual:t('识图练习','Visual practice')}
  return <section className="vf-memory" aria-label={t('学习记忆','Learner memory')}>
    <h2><Brain aria-hidden/>{t('学习记忆','Learner memory')}</h2>
    {space.quiz_pending ? <p className="om-muted-note">
      {t('交卷后可查看记忆来源。','Memory sources are available after submission.')}
    </p> : <>
      {uncertain && focus && <a className="vf-memory-review" href={'#'+prefix+uncertain.id}
        onClick={e=>{
          e.preventDefault()
          const fact = document.getElementById(prefix+uncertain.id) as HTMLDetailsElement
          history.current!.open = true
          fact.open = true
          fact.querySelector('summary')!.focus()
          fact.scrollIntoView({block:'nearest'})
        }}>
        <span><strong>{lesson(focus.topic)}</strong><small>{t('最近一次不确定，查看作答','Review your last unsure answer')}</small></span>
        <ArrowUpRight aria-hidden/>
      </a>}
      {recent.length ? <details ref={history}>
        <summary><History aria-hidden/>{t('作答记录','History')}
          <span>{t(`${facts.length} 次学习，${traces.length} 次作答`,
            `${facts.length} ${facts.length === 1 ? 'session' : 'sessions'}, ${traces.length} ${traces.length === 1 ? 'attempt' : 'attempts'}`)}</span>
          <ChevronRight aria-hidden/>
        </summary>
        {recent.map((f,i)=><details className="vf-memory-session" key={f.id} id={prefix+f.id}>
          <summary>
            <span>{surface[f.surface]} · {t(`第 ${recent.length-i} 次学习`,`Session ${recent.length-i}`)}
              <small>{t(`${f.attempts.length} 题，不确定 ${f.uncertain}，借助提示或解析 ${f.aided}`,
                `${f.attempts.length} ${f.attempts.length === 1 ? 'question' : 'questions'}, ${f.uncertain} unsure, ${f.aided} aided`)}</small>
            </span>
            <ChevronRight aria-hidden/>
          </summary>
          <ol>{f.attempts.map(id=>{
            const a = byId.get(id)!
            return <li key={id}>
              <strong>{lesson(a.topic)}</strong>
              <p>{t('我的答案','My answer')} · {a.choice ?? t('未选','No choice')}{a.confidence === 'uncertain' && '?'}</p>
              <small>{new Date(a.at).toLocaleString(ui)}</small>
            </li>
          })}</ol>
          <details>
            <summary>{t('记录编号','Record IDs')}<ChevronRight aria-hidden/></summary>
            <small>L2 · {surface[f.surface]} · {t('会话','Session')} · {f.session}</small>
            {f.attempts.map((id,j)=><small key={id}>{j+1}. L1 · {t('作答','Attempt')} · {id}</small>)}
          </details>
        </details>)}
      </details> : <p className="om-muted-note">{t('还没有作答记录。','No attempts yet.')}</p>}
      <MemoryGraph data={data} sessions={surface} />
    </>}
    <details>
      <summary><FilePenLine aria-hidden/>{t('学习档案','Learner profile')}
        <span>{profile.markdown ? t('编辑','Edit') : t('填写','Add')}</span><ChevronRight aria-hidden/>
      </summary>
      <form onSubmit={e=>{
        e.preventDefault()
        save.mutate({markdown:String(new FormData(e.currentTarget).get('markdown'))})
      }}>
        <label>L3 · {profile.id}
          <textarea ref={fieldRadius} name="markdown" key={profile.markdown} defaultValue={profile.markdown} rows={4}
            onChange={()=>save.reset()} disabled={save.isPending}/>
        </label>
        <p className="om-muted-note">{t('档案随空间同步。写入 #scratchpad 可优先使用草稿纸。','Your profile syncs with this space. Add #scratchpad to prefer the scratchpad.')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="primary" disabled={save.isPending}>{t('保存档案','Save profile')}</button>
          {save.isSuccess && 'markdown' in save.variables && save.variables.markdown === profile.markdown &&
            <p role="status">{t('档案已保存','Profile saved')}</p>}
        </div>
      </form>
    </details>
    <details className="vf-memory-briefs">
      <summary><Bell aria-hidden/>{t('督学简报','Study briefs')}
        <span>{!enabled ? t('未启用','Off') : data.muted ? t('本空间已暂停','Muted here') : t('已启用','On')}</span>
        <ChevronRight aria-hidden/>
      </summary>
      <label>
        <input type="checkbox" checked={enabled} onChange={event => {
          localStorage.setItem(preference,event.target.checked ? 'on':'off')
          window.dispatchEvent(new Event(preference))
        }}/>{t('启用主动督学（此设备）','Enable briefs on this device')}
      </label>
      <label>
        <input type="checkbox" key={String(data.muted)+save.isError} defaultChecked={data.muted} disabled={save.isPending}
          onChange={e=>save.mutate({muted:e.target.checked})}/>{t('暂停本空间简报','Mute briefs in this space')}
      </label>
    </details>
    {save.error && <p role="alert">{t('更改未保存，请重试。','Changes were not saved. Try again.')}</p>}
  </section>
}

export function Brief({space,hint,pending}:{space:Workbench;hint?:()=>void;pending?:boolean}) {
  const { t, ui } = useLanguage()
  const lesson = lessonText(space.id, ui)
  const {data,enabled,error} = useMemory(space.id,false)
  const [dismissed,setDismissed] = useState(false)
  const [elapsed,setElapsed] = useState(0)
  const marker = useRef<HTMLElement>(null)
  const card = space.practice
  const active = enabled && !dismissed && !error && !!data?.evidence && !space.quiz_pending
  const waiting = active && !!card && !card.attempt && !card.sheet && !card.hints.length
  useEffect(()=>{
    if (!waiting) return
    let timer:number
    let visible = false
    function reset() {
      clearTimeout(timer)
      setElapsed(0)
      if (!document.hidden && visible)
        timer = window.setTimeout(()=>setElapsed(180),180000)
    }
    const observer = new IntersectionObserver(([entry])=>{
      visible = entry.isIntersecting
      reset()
    })
    observer.observe(marker.current!.parentElement!)
    document.addEventListener('visibilitychange',reset)
    return ()=>{
      clearTimeout(timer)
      observer.disconnect()
      document.removeEventListener('visibilitychange',reset)
    }
  },[waiting])
  if (!active || !data.evidence || card && !waiting) return null
  const brief = proactiveBrief({...data.evidence,enabled,
    practice:card ? {topic:card.topic,session:card.batch_token,seconds:elapsed} : null})
  const labels = {
    needs_remediation:t('待补','Needs review'), needs_verification:t('待独立验证','Needs an independent retest'),
    drift:t('汇总出处有变','Summary source changed'), due:t('错题闪卡已满一天，待复习','Mistake card due after one day'),
    repeat:t('连续两次答错','Two incorrect attempts in a row'), stall:t('本题已思考 3 分钟','Three minutes on this question'),
    mastered:t('暂时掌握','Provisional mastery'),
  }
  if (!brief) return waiting ? <section aria-hidden ref={marker} /> : null
  const [first,second] = brief.reasons
  const scratch = data.profile.markdown.split(/\s+/).includes('#scratchpad')
  return <section ref={marker} className="vf-brief" aria-label={t('主动督学简报','Study brief')}>
    <div className="om-section-header">
      <h2><Bell aria-hidden/>{brief.kind === 'opening' ? t('3 分钟复习','Three-minute review') :
        brief.kind === 'synthesis' ? t('串联考点','Connect topics') : t('换个思路','Try another approach')}</h2>
      <button aria-label={t('关闭简报','Dismiss brief')} onClick={()=>setDismissed(true)}><X aria-hidden/></button>
    </div>
    {brief.kind === 'synthesis' ? <p>{t(`想一个同时用到「${lesson(first.topic)}」和「${lesson(second.topic)}」的例子。两者分别起什么作用？`,
      `Find an example that uses both ${lesson(first.topic)} and ${lesson(second.topic)}. What does each contribute?`)}</p> :
      <p>{lesson(first.topic)} · {labels[first.reason]}</p>}
    {card && (scratch ? <a className="underline min-h-11" href="#practice-scratchpad">
      {t('打开草稿纸，写下关键步骤后可选择诊断','Go to the scratchpad for optional step diagnosis')}</a> :
      <button className="self-start" disabled={pending} onClick={hint}>{t('查看第一步提示','Show the first hint')}</button>)}
    <details>
      <summary>{t('查看依据','View details')} · {brief.reasons.length}<ChevronRight aria-hidden/></summary>
      {brief.reasons.map(({topic,reason,ids})=><p key={reason+topic+ids.join()} className="om-muted-note">
        {lesson(topic)} · {labels[reason]} · {ids.join(' · ')}
      </p>)}
    </details>
  </section>
}
