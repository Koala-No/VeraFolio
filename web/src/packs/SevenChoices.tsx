import { useState } from 'react'
import { useLanguage } from '../language'
import { letters } from './choiceGroups'

export { sevenChoices, sevenKey } from './choiceGroups'

export function SevenChoices({numbers, value, onChange, keys, disabled}: {
  numbers: string[]; value: string; onChange: (value: string) => void; keys?: string[]; disabled?: boolean
}) {
  const { t } = useLanguage()
  const answers = value.split(',')
  const [current, setCurrent] = useState(0)
  const active = t('第 ', 'Blank ') + numbers[current] + t(' 空','')
  function change(index: number, next: string) {
    const updated = numbers.map((_,i) => i === index ? next : answers[i])
    onChange(updated.join(','))
    const empty = updated.findIndex((v,i) => !v && i > index)
    if (next && updated.some(v => !v)) setCurrent(empty === -1 ? updated.findIndex(v => !v) : empty)
  }
  return <fieldset className="grid gap-2 min-w-0" disabled={disabled}>
    <legend className="font-medium">{t('七选五', 'Choose five of seven')} · {answers.filter(Boolean).length} / 5</legend>
    <div className="vf-blanks">
      {numbers.map((number,i) => <button key={number} type="button" aria-pressed={i === current}
        aria-label={t('第 ', 'Blank ') + number + t(' 空','')} onClick={() => setCurrent(i)}>
        <small>{number}</small>{answers[i] || '·'}
      </button>)}
    </div>
    <div role="group" className="vf-sentences" aria-label={active}>
      {[...letters].map(letter => {
        const used = answers.indexOf(letter)
        const occupied = used >= 0 && used !== current
        return <button key={letter} type="button" aria-pressed={letter === answers[current]} disabled={occupied}
          title={occupied ? t('已用于第 ', 'Used in blank ') + numbers[used] + t(' 空','') : active + ' · ' + letter}
          onClick={() => change(current, letter === answers[current] ? '' : letter)}>{letter}</button>
      })}
    </div>
    <div className="vf-seven-footer">
      <span aria-live="polite">{active} · {answers[current] || t('请选择 A 至 G','Choose A to G')}</span>
      {answers.some(Boolean) && <button type="button" onClick={() => { onChange(''); setCurrent(0) }}>
        {t('清空选择','Clear choices')}
      </button>}
    </div>
    {keys && <div role="status" className="vf-drill-review">
      {numbers.map((n,i) => <p key={n}>{n} · {answers[i] || t('未选','Blank')} · {keys[i]
        ? (keys[i] === answers[i] ? t('与参考答案一致','Matches reference') : t('参考答案 ', 'Reference ') + keys[i])
        : t('暂无可核对答案','No key available')}</p>)}
    </div>}
  </fieldset>
}
