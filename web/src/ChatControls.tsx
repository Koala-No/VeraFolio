import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Globe, Shapes, Users } from 'lucide-react'
import { modes } from '../../verafolio/chat.json'
import { request } from './api'
import { useLanguage } from './language'
import { localSettings, type ChatMode, type Middleware, type ModelRole, type ReplyInfo } from './providers'
import { server } from './storage'
import { webSearchAvailable } from './webSearch'

type Settings = Pick<Middleware, 'provider' | 'models'>
export const answerModes = Object.keys(modes) as (keyof typeof modes)[]

export function useChatControls(space?: string) {
  const { t } = useLanguage()
  const remote = server && space
  const { data } = useQuery<Settings>({
    queryKey: ['middleware', space, 'chat'],
    queryFn: () => remote ? request<Settings>('/' + space + '/middleware?models_only=true') : localSettings(),
    initialData: remote ? undefined : localSettings,
    staleTime: 60000,
  })
  const [mode, setMode] = useState<ChatMode>('')
  const [choice, setChoice] = useState('main')
  const [override, setOverride] = useState<boolean>()
  const models = data?.models
  const provider = data?.provider
  const choices = useMemo(() => {
    const choices: {id: string; role: ModelRole; label: string; model: string; provider: string}[] = []
    if (models && provider) {
      for (const role of ['main', 'task'] as const) {
        const title = role === 'main' ? t('主模型','Main model') : t('任务模型','Task model')
        choices.push({ id: role, role, label: models[role] + ' · ' + title, model: models[role], provider })
      }
      for (const backup of models.backups ?? []) {
        if (choices.some(entry => entry.model === backup.model && entry.provider === backup.provider)) continue
        choices.push({ id: JSON.stringify([backup.provider, backup.model]), role: backup, ...backup,
          label: backup.model + ' · ' + new URL(backup.provider).host })
      }
      const taken = new Set(choices.filter(item => item.provider === provider).map(item => item.model))
      for (const model of models.available ?? []) {
        if (taken.has(model)) continue
        choices.push({ id: JSON.stringify([provider, model]), role: { provider, model }, label: model, model, provider })
      }
    }
    return choices
  }, [models, provider, t])
  const options = useMemo(() => choices.map(({id,label}) => <option key={id} value={id}>{label}</option>), [choices])
  const selected = choices.find(option => option.id === choice) ?? choices[0]
  useEffect(() => setOverride(undefined), [selected?.provider, selected?.model, models?.web_search])
  const supported = !!selected && webSearchAvailable(selected.provider, selected.model)
  const webSearch = supported && (override ?? (selected.provider === provider && !!models?.web_search))
  const search = t('联网搜索', 'Web search')
  const searchHelp = supported ? t('允许本次回答使用联网搜索', 'Allow web search for this reply')
    : t('此模型没有可用的联网搜索接口', 'Web search is unavailable for this model')
  return {
    mode, setMode, webSearch, role: selected?.role ?? 'main', model: selected?.model, provider: selected?.provider,
    resetSearch: () => setOverride(undefined),
    modePicker: <label className="vf-mode-picker">
      <Shapes aria-hidden/>
      <select aria-label={t('回答模式','Answer mode')} value={mode} onChange={e => setMode(e.target.value as ChatMode)}>
        <option value="">{t('常规','General')}</option>
        {answerModes.map(key => <option key={key} value={key}>{t(modes[key][0], key)}</option>)}
      </select><ChevronDown aria-hidden/>
    </label>,
    modelPicker: <label className="vf-model-picker">
      <Users aria-hidden/>
      <select aria-label={space ? t('使用模型','Use model') : t('对话模型','Chat model')}
        title={selected?.label} value={selected?.id ?? ''} disabled={!selected}
        onChange={event => { setChoice(event.target.value); setOverride(undefined) }}>
        {!selected && <option value="">{t('未连接模型','No model')}</option>}
        {options}
      </select><ChevronDown aria-hidden/>
    </label>,
    searchToggle: <button type="button" className="vf-search-toggle" aria-label={search} title={searchHelp}
      aria-description={searchHelp} disabled={!supported} aria-pressed={webSearch} onClick={() => setOverride(!webSearch)}>
      <Globe aria-hidden/>{t('联网','Web')}
    </button>,
  }
}

export function useModelPrompt(refocus: () => void, configure?: () => void,
  local?: { name: string; create: (importSources: boolean) => void }) {
  const { t } = useLanguage()
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  return {
    open: () => dialog.current!.showModal(),
    prompt: configure && <dialog ref={dialog} className="om-import-dialog vf-connect-dialog" aria-labelledby={id}
      onClose={event => {
        const next = event.currentTarget.returnValue
        event.currentTarget.returnValue = ''
        refocus()
        if (next === 'configure') configure()
        if (next === 'space' || next === 'import') local!.create(next === 'import')
      }}>
      <h2 id={id}>{local?.name ? t('开始学习 ', 'Study ') + local.name : t('现在配置模型吗？','Set up a model now?')}</h2>
      <p>{t('还没有连接模型。你的问题会留在这里。','No model is connected yet. Your draft will stay here.')}</p>
      {local && <>
        <p>{t('创建学习空间、导入资料和做题都可以离线完成。', 'Create a space, import materials and practice offline.')}</p>
        <div className="flex-wrap mb-3">
          <button type="button" onClick={() => dialog.current!.close('import')}>{t('导入资料', 'Import materials')}</button>
          <button type="button" className="primary" onClick={() => dialog.current!.close('space')}>
            {local.name ? t('创建 ', 'Create ') + local.name + t('空间',' space') : t('创建学习空间','Create a space')}
          </button>
        </div>
      </>}
      <div>
        <button type="button" onClick={() => dialog.current!.close()}>{t('稍后','Later')}</button>
        <button type="button" className={local ? '' : 'primary'} onClick={() => dialog.current!.close('configure')}>{t('去配置','Set up now')}</button>
      </div>
    </dialog>,
  }
}

export function ReplyLabel({ info }: { info: ReplyInfo }) {
  const { t } = useLanguage()
  return <span className="vf-reply-label">
    {info.model} · {info.mode ? t(modes[info.mode][0], info.mode) : t('常规','General')}
    {info.webSearch && t(' · 允许联网',' · Web enabled')}
  </span>
}
