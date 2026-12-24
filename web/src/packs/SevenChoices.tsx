import { useLanguage } from '../language'
import { letters } from './choiceGroups'

export { sevenChoices, sevenKey } from './choiceGroups'

export function SevenChoices({numbers, value, onChange, keys, disabled}: {
  numbers: string[]; value: string; onChange: (value: string) => void; keys?: string[]; disabled?: boolean
}) {
  const { t } = useLanguage()
  const answers = value.split(',')
  function change(index: number, next: string) {
    onChange(numbers.map((_,i) => i === index ? next : answers[i]).join(','))
  }
  return <fieldset className="grid gap-2 min-w-0" disabled={disabled}>
    <legend className="font-medium">{t('七选五', 'Choose five of seven')} · {answers.filter(Boolean).length} / 5</legend>
    <div className="flex flex-wrap gap-2">
      {numbers.map((number,i) => <label className="grid gap-1 min-w-12" key={number}>
        {number}
        <select className="vf-pack-select min-h-11" aria-label={t('第 ', 'Blank ') + number + t(' 空','')}
          value={answers[i] || ''} onChange={e => change(i,e.target.value)}>
          <option value="">{t('空','Blank')}</option>
          {[...letters].map(letter => <option key={letter} disabled={letter !== answers[i] && answers.includes(letter)}>
            {letter}
          </option>)}
        </select>
      </label>)}
    </div>
    <button type="button" className="justify-self-start" disabled={!answers.some(Boolean)} onClick={() => onChange('')}>
      {t('清空选择','Clear choices')}
    </button>
    {keys && <div role="status" className="vf-drill-review">
      {numbers.map((n,i) => <p key={n}>{n} · {answers[i] || t('未选','Blank')} · {keys[i]
        ? (keys[i] === answers[i] ? t('与参考答案一致','Matches reference') : t('参考答案 ', 'Reference ') + keys[i])
        : t('暂无可核对答案','No key available')}</p>)}
    </div>}
  </fieldset>
}
