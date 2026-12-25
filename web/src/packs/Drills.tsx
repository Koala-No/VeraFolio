import { Combobox } from '../Popover'
import { fieldRadius } from '../fieldRadius'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Workbench } from '../api'
import { AnswerMarkdown } from '../AnswerMarkdown'
import { fileLabel } from '../filePrivacy'
import { useLanguage } from '../language'
import { InkLayer } from '../Ink'
import { QuestionChoices } from '../Quiz'
import { Tutor } from '../Tutor'
import { digest } from '../study'
import { readDrill, useDrillRecord } from '../drillRecord'
import type { BankItem, LocalBank, Position } from './examBank'
import type { Drill, View } from './domain'
import type { Problem } from './exercises'
import { SevenChoices } from './SevenChoices'
import { QuestionTutor } from './QuestionCards'

export function Practice({space, view, bank, matches, move, warmups}: {
  space:Workbench; view:View; bank:LocalBank; matches:LocalBank['items']; move:(cursor:Position) => void; warmups?:Problem[]
}) {
  const {t} = useLanguage()
  const {module, index, folder} = bank.cursor
  const items = !bank.items.length && warmups && folder === undefined ? warmups : matches
  const count = items.length
  const current = items[index]
  const groups = matches.flatMap((q,i) => q.seven ? [i] : [])
  const root = '/' + space.id
  const previous = useQuery({queryKey:['drill',root,space.domain.pack,matches[index]?.id ?? index],
    enabled:!!current, gcTime:0, networkMode:'always', queryFn:async () => {
      const id = 'path' in current ? current.id : await digest([space.domain.pack,view.subject,'warmup',current.prompt])
      return readDrill(space.id, id)
    }})
  const budget = view.modules?.find(([name]) => folder === undefined ? name === module
    : matches[index]?.module.startsWith(name.slice(0,2)))?.[2]
  const go = (n:number) => move({...bank.cursor,index:n})
  return <>
    <div className="vf-drill-nav">
      {view.modules && folder === undefined && <Combobox aria-label={t('训练模块','Module')} value={module}
        onChange={module => move({subject:view.subject,module,index:0})}
        options={view.modules.map(([name,en])=>({value:name,label:t(name,en)}))} />}
      {items === warmups && <span>{t('本机题库 · 随堂自测','Local bank · Warm-up')}</span>}
      {groups.length > 0 && <Combobox aria-label={t('七选五题组','Seven-choice passage')}
        value={groups.includes(index) ? String(index) : ''} onChange={value=>go(Number(value))}
        options={[{value:'',label:t('跳到七选五','Go to seven-choice practice'),disabled:true},...groups.map(n=>{
          const q = matches[n]
          const {numbers} = q.seven!
          return {value:String(n),label:t('七选五','Choose five')+' · '+q.path.split('/').at(-2)+' · '+numbers[0]+'–'+numbers.at(-1)}
        })]} />}
      {count > 1 && <div>
        <button onClick={() => go(index-1)} disabled={!index}>{t('上一题','Previous')}</button>
        <label>{t('题序','Item')} <input type="number" min={1} max={count} value={index+1} onChange={e => {
          const n = e.target.valueAsNumber
          if (Number.isInteger(n) && n > 0 && n <= count) go(n-1)
        }}/> / {count}</label>
        <button onClick={() => go(index+1)} disabled={index+1 === count}>{t('下一题','Next')}</button>
      </div>}
    </div>
    {!current ? <p>{t('此科目还没有练习题。请打开对应学科的题库文件夹或 ZIP。','No items here yet. Open a bank folder or ZIP for this subject.')}</p> :
      previous.error ? <p role="alert">{t('无法读取上次作答。','Could not load the last response.')}
        <button disabled={previous.isFetching} onClick={() => previous.refetch()}>{t('重试','Retry')}</button>
      </p> :
      previous.data && <Exercise key={previous.data.id} {...previous.data} item={current}
        space={space} view={view} images={bank.images} budget={budget}/>}
  </>
}

function ReadingSense({text}: {text:string}) {
  const {t} = useLanguage()
  const [word, select] = useState('')
  const tokens = text.split(/([a-z]+(?:['’-][a-z]+)*)/i)
  const words = new Set(tokens.filter((_,i) => i%2))
  return <>
    {!!words.size && <label className="vf-pack-label">{t('选择原文词语','Select a word')}
      <Combobox value={word} onChange={select} options={[{value:'',label:t('按出现顺序','In reading order')},
        ...[...words].map(w=>({value:w,label:w}))]} />
    </label>}
    {word ? <p className="vf-drill-prose">{tokens.map((s,i) => s === word ? <mark key={i}>{s}</mark> : s)}</p>
      : <AnswerMarkdown text={text}/>}
    {word && <p>{t('写出语境中的词义与判断依据','Explain the meaning in context and cite a clue')} · {word}</p>}
  </>
}

function Exercise({item, id, saved, draft, view, images, budget, space}: {
  space:Workbench; item: BankItem | Problem; id:string; saved:Drill|null; draft:Drill|null
  view:View; images:LocalBank['images']; budget?:number
}) {
  const {t} = useLanguage()
  const card = 'path' in item ? item : undefined
  const choice = 'path' in item ? item.choice : item
  const seven = card?.seven
  const {entry, completed, review, locked, start, begin, elapsed, change, restart, saving, graded} =
    useDrillRecord(space.id, {id, saved, draft}, !!budget)
  const {answer, marked, attempt} = entry
  const ready = seven ? /^(?:[A-G],){4}[A-G]$/.test(answer) && new Set(answer.split(',')).size === 5 : !!answer.trim()
  const critique = [...view.rubric.map(rule => t(...rule)), answer].join(' ').replace(/[\r\n]+/g,' ')
  const material = card?.material && <AnswerMarkdown text={card.material}/>
  return <section className="grid gap-3 min-w-0" aria-label={card ? t('本机题卡','Local question') : t('内置专项题','Built-in drills')}>
    <div className="flex gap-2 flex-wrap items-center om-muted-note">
      <span className="om-badge">{completed ? t(`已练 ${completed} 次`,`Practiced ${completed} times`) : t('未练习','New')}</span>
      <span>{t(`第 ${attempt} 次练习`,`Practice ${attempt}`)}</span>
      {card && <>
        <span className={card.suspended ? 'om-badge om-badge-warn' : 'om-badge'}>{card.suspended ? t('待核 · 暂停判分','Suspended · no grading') :
          t('未核验 · 仅练习','Unverified · practice only')}</span>
        <span>{t('来源','Source')} · {fileLabel(card.path)}</span>
        {!!card.missingImages && <p>{t('缺少插图，请选择含 _assets 的题库根目录。','Missing figures. Select the bank root including _assets.')}</p>}
        {!card.stem && <p>{t('缺少题干，请核对原卷。','Question missing. Check the original.')}</p>}
        {card.suspended && !card.missingImages && !!card.stem && <p>{!card.answer
          ? t('原题未提供答案。','No answer in source.') : t('题卡含待核内容，请核对原卷。','This card needs verification against the original.')}</p>}
      </>}
      {budget && <>
        <span className="tabular-nums">{elapsed} / {budget} {t('秒','s')} {elapsed >= budget && t('时间已到','Time up')}</span>
        {!start && !review && <button onClick={() => begin(Date.now()-elapsed*1000)}>{elapsed
          ? t('继续计时','Resume timer') : t('开始计时','Start timer')}</button>}
      </>}
    </div>
    {(!budget || start || review) && <div className={view.mode === 'markup'
      ? 'vf-drill-markup grid gap-4 min-w-0' : 'grid gap-3 min-w-0'}>
      <div className="grid gap-3 content-start min-w-0">
        {card && <>
          {view.mode === 'sense' && !seven && (card.material || !choice) ? <ReadingSense text={card.material || card.stem} /> : !!card.material && (view.mode === 'markup'
            ? <InkLayer heading={<h3 className="font-medium">{t('给定材料','Source text')}</h3>}
                citation={{document_id:'passage:'+id, document:card.path, page:1, page_text:card.material, passage:card.material}}>{material}</InkLayer>
            : material)}
          {!choice && (card.material || view.mode !== 'sense' || seven) && <AnswerMarkdown text={card.stem}/>}
          {card.assets.map(asset => <img key={asset} src={images[asset]} alt={fileLabel(asset)} className="max-w-full h-auto"/>)}
        </>}
        {choice && <fieldset className="question" disabled={locked}>
          <legend>{card ? <AnswerMarkdown text={choice.prompt}/> : choice.prompt}</legend>
          <QuestionChoices question={{id,...choice}} lesson={text => text} selected={answer} pick={answer => change({answer})}/>
        </fieldset>}
      </div>
      <div className="grid content-start gap-2 min-w-0">
        {seven ? <SevenChoices numbers={seven.numbers} value={answer} disabled={locked}
          onChange={answer => change({answer})} keys={review ? seven.keys : undefined}/> :
          !choice && <label className="vf-drill-reply">{t('我的作答','My response')}
            <textarea ref={fieldRadius} rows={budget ? 2 : 5} maxLength={16000} readOnly={locked}
              value={answer} onChange={e => change({answer:e.target.value})}/>
          </label>}
        {!budget && !seven && view.rubric.map((criterion,i) => <label className="flex items-center gap-2 min-h-11" key={i}>
          <input type="checkbox" checked={marked.includes(i)} disabled={locked} onChange={e =>
            change({marked:e.target.checked ? [...marked,i] : marked.filter(n => i !== n)})}/>{t(...criterion)}
        </label>)}
        {saving.error && !review && <p role="alert">{t('未能保存草稿。','Could not save the draft.')}
          <button onClick={() => saving.mutate(entry)}>{t('重试','Retry')}</button>
        </p>}
        {!review && <button className="primary justify-self-start" onClick={() => graded.mutate({...entry, seconds:elapsed})}
          disabled={!ready || graded.isPending}>
          {budget ? t('结束计时','Finish drill') : choice || seven ? t('核对答案','Check answer') : t('逐点评议','Review points')}
        </button>}
        {graded.error && <p role="alert">{t('作答未保存，请保留此页并重试。','Response not saved. Keep this page open and retry.')}</p>}
        {card && !budget && <QuestionTutor key={attempt} space={space} card={card} images={images}
          response={review ? answer : undefined}/>}
        {review && <>
          {!('path' in item) && <div className="vf-drill-review" role="status">
            <strong>{answer === item.answer ? t('答对了','Correct') : t('再想一想','Review this step')}
              {' · '}{t('答案 ','Answer ')}{item.answer}</strong>
            <AnswerMarkdown text={item.explanation}/>
          </div>}
          {card && !seven && <section className="vf-drill-review" aria-label={t('自查','Self-review')}>
            {!budget && !!view.rubric.length && <strong>{t('自查','Self-review')} · {marked.length} / {view.rubric.length}</strong>}
            {view.rubric.map((rule,i) => <p key={i}>{budget ? '' : marked.includes(i) ? t('已核对 · ','Checked · ') :
              t('待补 · ','Revise · ')}{t(...rule)}</p>)}
            {card.suspended ? <p>{t('请核对原卷，已暂停答案对照。','Check the original. Key comparison is suspended.')}</p> :
              <div><strong>{t('原题答案','Source key')} · {card.answer}</strong><AnswerMarkdown text={card.solution}/></div>}
            {[...new Set(card.links)].map(link => <span key={link}>[[{link}]]</span>)}
          </section>}
          <button className="justify-self-start" onClick={restart}>{t('再练一次','Practice again')}</button>
          {space.tutor_available && card && !card.suspended && !budget && !seven && !!view.rubric.length &&
            <details>
              <summary className="min-h-11 cursor-pointer">{t('请模型逐点评议','Ask for a rubric review')}</summary>
              <p>{t('题库原文不随作答发送。','The bank text stays on this device.')}</p>
              {critique.length > 500 && <p>{t('已截取前 500 字，请编辑要评议的部分。','First 500 characters selected. Edit the excerpt before sharing.')}</p>}
              <Tutor space={space} task="rubric" initial={critique.slice(0,500)} />
            </details>}
        </>}
      </div>
    </div>}
  </section>
}
