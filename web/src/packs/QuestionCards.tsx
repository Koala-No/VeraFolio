import { useState } from 'react'
import type { Workbench } from '../api'
import { AnswerMarkdown } from '../AnswerMarkdown'
import { fileLabel } from '../filePrivacy'
import { useLanguage } from '../language'
import { questionPage } from '../markdown'
import { server } from '../storage'
import { Tutor } from '../Tutor'
import type { BankItem, LocalBank } from './examBank'

export function QuestionTutor({ space, card, images, response }: {
  space: Workbench; card: BankItem; images?: LocalBank['images']; response?: string
}) {
  const { t } = useLanguage()
  const [share, setShare] = useState(false)
  if (server || space.quiz_pending || !card.stem) return null
  const figures = [...new Set(card.assets)].flatMap(path => {
    const url = images?.[path]
    return url && /^data:image\/\w+;base64,/.test(url) ? [{ name: fileLabel(path), url }] : []
  })
  const text = [questionPage(card.material).passage, questionPage(card.stem).passage,
    share && response && t('我的作答', 'My response') + ' · ' + response].filter(Boolean).join('\n\n')
  return <details>
    <summary className="min-h-11 cursor-pointer">{t('针对整题提问', 'Ask about this question')}</summary>
    {space.tutor_available ? <>
      <p>{t('发送前请核对材料、题干和选项。独立的答案与解析已排除。',
        'Review the passage, prompt and choices before sending. Separate keys and solutions are excluded.')}</p>
      {response && <label><input type="checkbox" checked={share} onChange={e => setShare(e.target.checked)} />
        {t('附上我的作答', 'Include my response')}</label>}
      <Tutor space={space} task="question" bankText={text} figures={figures}/>
    </> : <p>{t('请先在设置中配置模型服务。', 'Set up a model in Settings first.')}</p>}
  </details>
}

export function TemporaryCards({ space, cards }: { space: Workbench; cards: BankItem[] }) {
  const { t } = useLanguage()
  const [index, setIndex] = useState(0)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [review, setReview] = useState(false)
  const card = cards[index]
  const answer = drafts[index] ?? ''
  function move(next: number) {
    setReview(false)
    setIndex(next)
  }
  return <section className="grid gap-3 min-w-0 wrap-anywhere" aria-label={t('题卡练习', 'Question cards')}>
    {cards.length > 1 && <div className="flex justify-between items-center">
      <button disabled={!index} onClick={() => move(index - 1)}>{t('上一题', 'Previous')}</button>
      <span>{index + 1} / {cards.length}</span>
      <button disabled={index === cards.length - 1} onClick={() => move(index + 1)}>{t('下一题', 'Next')}</button>
    </div>}
    {card.material && <AnswerMarkdown text={card.material}/>}
    <AnswerMarkdown text={card.stem}/>
    {!!card.missingImages && <p>{t('缺少插图，请从专项练习导入题库目录。', 'Import the bank folder in Subject drills for missing images.')}</p>}
    <label className="grid">{t('我的作答', 'My response')}
      <textarea rows={3} maxLength={16000} value={answer} onChange={e => {
        setReview(false)
        setDrafts({...drafts, [index]: e.target.value})
      }}/>
    </label>
    {!review && <button disabled={!answer.trim()} onClick={() => setReview(true)}>{t('核对答案', 'Check answer')}</button>}
    {review && (card.suspended ? <p>{t('待核，请对照原卷。', 'Check against the original source.')}</p> :
      <section><strong>{t('原题答案', 'Source key')} · {card.answer}</strong><AnswerMarkdown text={card.solution}/></section>)}
    <QuestionTutor key={index + ':' + review} space={space} card={card} response={review ? answer : undefined}/>
  </section>
}
