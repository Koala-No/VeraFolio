import { ChevronDown } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useLanguage } from './language'
import './Popover.css'

type Floating = HTMLAttributes<HTMLDivElement> & {
  anchor: RefObject<HTMLElement | null>
  onDismiss: () => void
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
}

const layers: HTMLElement[] = []

export function Popover({ anchor, onDismiss, side = 'bottom', align = 'start', className = '', children, ...props }: Floating) {
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  useLayoutEffect(() => { dismiss.current = onDismiss })
  useLayoutEffect(() => {
    const menu = panel.current!
    const trigger = anchor.current!
    const parent = trigger.closest<HTMLElement>('.vf-popover')
    const viewport = window.visualViewport

    function position() {
      const rect = trigger.getBoundingClientRect()
      const left = viewport?.offsetLeft ?? 0
      const top = viewport?.offsetTop ?? 0
      const limit = left + (viewport?.width ?? innerWidth) - 8
      const bottom = top + (viewport?.height ?? innerHeight) - 8
      const above = rect.top - top - 14
      const below = bottom - rect.bottom - 6
      const up = side === 'top' ? above >= Math.min(menu.scrollHeight, 260) || above > below
        : below < Math.min(menu.scrollHeight, 260) && above > below
      menu.style.setProperty('--anchor-width', rect.width + 'px')
      menu.style.maxWidth = Math.max(0, limit - left - 8) + 'px'
      const available = Math.min(bottom - top - 8, up ? above : below)
      menu.style.maxHeight = Math.max(44, available) + 'px'
      const x = align === 'start' ? rect.left : rect.right - menu.offsetWidth
      menu.style.left = Math.max(left + 8, Math.min(x, limit - menu.offsetWidth)) + 'px'
      const y = up ? rect.top - menu.offsetHeight - 6 : rect.bottom + 6
      menu.style.top = Math.max(top + 8, Math.min(y, bottom - menu.offsetHeight)) + 'px'
    }
    function outside(event: Event) {
      const target = event.target as Node
      if (menu.contains(target) || trigger.contains(target)) return
      if (layers.slice(layers.indexOf(menu) + 1).some(layer => layer.contains(target))) return
      dismiss.current()
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing || layers.at(-1) !== menu) return
      event.preventDefault()
      event.stopPropagation()
      dismiss.current()
      trigger.focus({ preventScroll: true })
    }

    layers.push(menu)
    menu.showPopover()
    position()
    const observer = new ResizeObserver(position)
    observer.observe(menu)
    observer.observe(trigger)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    window.addEventListener('keydown', escape, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    const initial = menu.querySelector<HTMLElement>('[data-initial-focus], input:not([type=hidden]):enabled, [autofocus]')
    ;(initial ?? menu).focus({ preventScroll: true })
    return () => {
      layers.splice(layers.indexOf(menu), 1)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
      observer.disconnect()
      if (menu.matches(':popover-open')) menu.hidePopover()
      if (parent && parent.matches(':popover-open') && document.activeElement === document.body)
        trigger.focus({ preventScroll: true })
    }
  }, [anchor, align, side])

  // Stay in the modal's focus scope but outside enclosing forms, labels and clipping scroll panes.
  return createPortal(<div {...props} ref={panel} popover="manual" tabIndex={-1}
    className={'vf-popover ' + className}>{children}</div>, anchor.current?.closest('dialog') ?? document.body)
}

type Choice = { value: string; label: string; disabled?: boolean; lang?: string }
type Picker = {
  options: readonly Choice[]
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  'aria-label'?: string
  'aria-labelledby'?: string
  title?: string
  id?: string
  name?: string
  disabled?: boolean
  required?: boolean
  autoFocus?: boolean
  className?: string
}

export function Combobox({ options, value, defaultValue, onChange, disabled, name, required, className = '', ...labels }: Picker) {
  const { t } = useLanguage()
  const anchor = useRef<HTMLButtonElement>(null)
  const list = useId()
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState(defaultValue ?? options.find(o => !o.disabled)?.value)
  const [filter, setFilter] = useState('')
  const [cursor, setCursor] = useState('')
  const selected = options.find(option => option.value === (value ?? chosen))
  const key = filter.trim().toLocaleLowerCase()
  const visible = options.filter(o => o.label.toLocaleLowerCase().includes(key))
  const enabled = visible.filter(o => !o.disabled)
  const active = enabled.find(o => o.value === cursor) ?? enabled[0]
  const activeId = active && list + '-' + visible.indexOf(active)
  useLayoutEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])
  useLayoutEffect(() => {
    const form = anchor.current!.form
    const reset = () => setChosen(defaultValue ?? options.find(o => !o.disabled)?.value)
    form?.addEventListener('reset', reset)
    return () => form?.removeEventListener('reset', reset)
  }, [defaultValue, options])
  function expand() {
    setFilter('')
    setCursor(selected?.value ?? '')
    setOpen(true)
  }
  function choose(item: Choice) {
    setOpen(false)
    if (value === undefined) setChosen(item.value)
    anchor.current!.focus({ preventScroll: true })
    if (item.value !== selected?.value) onChange?.(item.value)
  }
  return <>
    <button {...labels} ref={anchor} type="button" role="combobox" disabled={disabled}
      className={'vf-combobox ' + className} aria-haspopup="listbox" value={selected?.value ?? ''}
      aria-controls={open ? list : undefined} aria-expanded={open} aria-required={required}
      onClick={() => open ? setOpen(false) : expand()}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          expand()
        }
      }}>
      <span lang={selected?.lang}>{selected?.label ?? t('请选择', 'Choose one')}</span><ChevronDown aria-hidden/>
    </button>
    {name && <input type={required ? 'text' : 'hidden'} className="vf-choice-value" aria-hidden="true"
      tabIndex={-1} name={name} value={selected?.value ?? ''} disabled={disabled} required={required}
      onChange={() => expand()} onInvalid={event => { event.preventDefault(); expand() }}/>}
    {open && <Popover anchor={anchor} onDismiss={() => setOpen(false)} className="vf-options">
      <input type="search" data-initial-focus="" value={filter} autoComplete="off" placeholder={t('搜索选项', 'Filter options')}
        aria-label={t('搜索选项', 'Filter options')} role="searchbox" aria-controls={list} aria-activedescendant={activeId}
        onChange={event => setFilter(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          const key = event.key
          if (key === 'Tab') {
            setOpen(false)
            anchor.current!.focus({ preventScroll: true })
            return
          }
          if (key === 'Enter') {
            event.preventDefault()
            if (active) choose(active)
          } else if (active && ['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(key)) {
            event.preventDefault()
            const i = enabled.indexOf(active) + (key === 'ArrowDown' ? 1 : -1)
            setCursor(enabled[key === 'Home' ? 0 : key === 'End' ? enabled.length - 1 : (i + enabled.length) % enabled.length].value)
          }
        }} />
      <div id={list} role="listbox" aria-label={labels['aria-label'] ?? t('选项', 'Options')}>
        {visible.map((item, index) => <div key={item.value} lang={item.lang} id={list + '-' + index} role="option"
          data-value={item.value} aria-selected={item === selected} aria-disabled={item.disabled}
          data-active={active === item} onPointerDown={event => event.preventDefault()}
          onClick={() => { if (!item.disabled) choose(item) }}>{item.label}</div>)}
      </div>
      {!visible.length && <p role="status">{t('没有匹配的选项', 'No matching options')}</p>}
    </Popover>}
  </>
}
