import { Combobox } from './Popover'
import { preferenceKey } from './persistence'
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'

export type Language = 'zh-CN' | 'en-US'
export type Translate = (zh: string, en: string) => string

function language(value: string): Language {
  if (value === 'zh-CN' || value === 'en-US') return value
  throw new Error('Unsupported language: ' + value)
}

function usePreference(key: string) {
  const [current, setCurrent] = useState(() => language(localStorage.getItem(key) ?? 'zh-CN'))
  function save(value: string) {
    const selected = language(value)
    localStorage.setItem(key, selected)
    setCurrent(selected)
  }
  return [current, save] as const
}

const Languages = createContext<{
  ui: Language
  output: Language
  setUI: (value: string) => void
  setOutput: (value: string) => void
  t: Translate
} | null>(null)

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [ui, setUI] = usePreference(preferenceKey('ui-language'))
  const [output, setOutput] = usePreference(preferenceKey('output-language'))
  const t: Translate = (zh, en) => ui === 'zh-CN' ? zh : en
  useLayoutEffect(() => {
    document.documentElement.lang = ui
  }, [ui])
  return <Languages value={{ ui, output, setUI, setOutput, t }}>{children}</Languages>
}

export function useLanguage() {
  const value = useContext(Languages)
  if (!value) throw new Error('Missing LanguageProvider')
  return value
}

export function LanguageControls() {
  const { ui, setUI, output, setOutput, t } = useLanguage()
  useLayoutEffect(() => {
    document.activeElement?.closest('.om-languages')?.scrollIntoView({ block: 'nearest' })
  }, [ui, output])
  return (
    <div className="om-preferences om-languages" onMouseDown={event => {
      if (event.detail > 1) event.preventDefault()
    }}>
      <label>
        {t('界面语言', 'Interface language')}
        <Combobox value={ui} onChange={setUI} options={[
          {value:'zh-CN',label:'简体中文界面',lang:'zh-CN'}, {value:'en-US',label:'English interface',lang:'en-US'},
        ]} />
      </label>
      <label>
        {t('模型输出语言', 'Model output language')}
        <Combobox value={output} onChange={setOutput} options={[
          {value:'zh-CN',label:'用简体中文回答',lang:'zh-CN'}, {value:'en-US',label:'Reply in English',lang:'en-US'},
        ]} />
      </label>
    </div>
  )
}
