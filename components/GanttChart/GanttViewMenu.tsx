'use client'

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { GRID_SKINS, NAME_PLACEMENTS, VIEW_MODES, type GanttViewOptions } from '@/lib/ganttView'
import WorkspaceIcon from '../WorkspaceIcon'
import { INDICATOR_META, type IndicatorsConfig } from './GanttChart'

const sections = { taskName: '任务名称', completed: '已完成的任务', skin: '皮肤', mode: '视图模式', markers: '甘特图标记' }
type Section = keyof typeof sections
const placements = { right: '右侧', inside: '内部', hidden: '不显示' }
const modes = { auto: '自动', compact: '紧凑', touch: '触控' }
const skins = { horizontal: '横线', none: '无分隔线', vertical: '竖线', grid: '网格' }
const toggles = {
  avatars: ['图表上的头像', '在任务条旁显示负责人的姓名首字'],
  today: ['今天的标记', '显示今天的位置，保留独立的状态日期'],
  daysOff: ['图表上的休息日', '按天查看时，显示或收起项目工作周中的休息日'],
  advanced: ['高级按钮', '在任务组或未分组的任务列表末尾显示添加任务和添加里程碑'],
  weekdays: ['工作日', '按天查看时，在日期下方显示星期'],
  strikeCompleted: ['删除线', '为任务表中已完成的任务加上删除线'],
  fadeCompleted: ['灰显', '淡化已完成的任务和任务条'],
}

function Tick({ checked }: { checked: boolean }) {
  return <span className="gv-check" aria-hidden>{checked && <svg width="12" height="12" viewBox="0 0 12 12">
    <path d="M1 6l3.5 3.5L11 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
  </svg>}</span>
}

function SkinIcon({ skin }: { skin: GanttViewOptions['skin'] }) {
  return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden>
    <rect x="1.5" y="1.5" width="17" height="17" rx="1" />
    {(skin === 'horizontal' || skin === 'grid') && <path d="M2 7h16M2 13h16" />}
    {(skin === 'vertical' || skin === 'grid') && <path d="M7 2v16M13 2v16" />}
  </svg>
}

function menuItems(panel: HTMLElement | null) {
  return Array.from(panel?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
}

type Props = {
  value: GanttViewOptions
  onChange: (next: GanttViewOptions) => void
  canAdd: boolean
  indicators?: IndicatorsConfig
  onIndicatorsChange?: (next: IndicatorsConfig) => void
  renderLayouts?: (startNaming: boolean) => ReactNode
  canSaveLayout: boolean
}

export default function GanttViewMenu({ value, onChange, canAdd, indicators, onIndicatorsChange, renderLayouts, canSaveLayout }: Props) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const main = useRef<HTMLDivElement>(null)
  const sub = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState<'menu' | 'layouts' | 'saveAs' | null>(null)
  const [section, setSection] = useState<Section | null>(null)
  const [narrow, setNarrow] = useState(false)
  const focusRequest = useRef<'first' | 'last' | 'sub' | 'layouts' | Section | null>(null)
  const hoverTimer = useRef<number | undefined>(undefined)

  function cancelHover() {
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current = undefined
  }
  // Allow a diagonal mouse path into the flyout across neighboring rows.
  function hover(key: Section | null) {
    if (narrow) return
    cancelHover()
    if (!section) setSection(key)
    else if (section !== key) hoverTimer.current = window.setTimeout(() => setSection(key), 160)
  }

  function close(focus = true) {
    cancelHover()
    setSection(null)
    setOpen(null)
    focusRequest.current = null
    if (focus) trigger.current?.focus({ preventScroll: true })
  }
  function back() {
    cancelHover()
    focusRequest.current = section
    setSection(null)
  }
  function showLayouts(startNaming: boolean) {
    cancelHover()
    focusRequest.current = null
    setSection(null)
    setOpen(startNaming ? 'saveAs' : 'layouts')
  }
  function showSection(key: Section) {
    cancelHover()
    if (key === section) menuItems(sub.current)[0]?.focus()
    else {
      focusRequest.current = 'sub'
      setSection(key)
    }
  }

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect()
      const menu = main.current
      if (!rect || !menu) return
      const { innerWidth: width, innerHeight: height } = window
      const left = Math.max(8, Math.min(rect.right - menu.offsetWidth, width - menu.offsetWidth - 8))
      const top = Math.max(8, Math.min(rect.bottom + 4, height - (open === 'menu' ? 168 : 320)))
      const stacked = left < 180
      setNarrow(stacked)
      Object.assign(menu.style, { left: left + 'px', top: top + 'px', maxHeight: height - top - 8 + 'px' })
      const popup = sub.current
      const anchor = menu.querySelector<HTMLElement>('[aria-expanded=true]')
      if (!anchor || !popup) return
      const y = stacked ? top : Math.max(8, Math.min(anchor.getBoundingClientRect().top - 8, height - popup.offsetHeight - 8))
      Object.assign(popup.style, {
        left: (stacked ? left : left - popup.offsetWidth) + 'px', top: y + 'px', maxHeight: height - y - 8 + 'px',
      })
    }
    const outside = (event: Event) => {
      const node = event.target as Node
      if (![trigger, main, sub].some(ref => ref.current?.contains(node))) close(false)
    }
    place()
    if (open === 'saveAs') main.current?.querySelector('input:focus')?.scrollIntoView({ block: 'nearest' })
    if (focusRequest.current) {
      const request = focusRequest.current
      focusRequest.current = null
      if (request === 'sub') {
        const choices = menuItems(sub.current)
        const target = choices.find(item => item.getAttribute('aria-checked') === 'true')
          ?? choices.find(item => !item.hasAttribute('data-back'))
        target?.focus()
      } else if (request === 'layouts') {
        main.current?.querySelector<HTMLButtonElement>('[data-view-layouts]')?.focus()
      } else if (request === 'first' || request === 'last') {
        menuItems(main.current).at(request === 'first' ? 0 : -1)?.focus()
      } else main.current?.querySelector<HTMLButtonElement>(`[data-section="${request}"]`)?.focus()
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      cancelHover()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open, section, narrow])

  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    cancelHover()
    const { key } = event
    event.stopPropagation()
    if (key === 'Escape') {
      event.preventDefault()
      if (section) back()
      else close()
      return
    }
    if (open !== 'menu') return
    if (key === 'Tab') { close(); return }
    const target = event.target as HTMLElement
    const inSub = sub.current?.contains(target)
    const horizontal = inSub && section === 'skin'
    const items = menuItems(inSub ? sub.current : main.current)
    const index = items.findIndex(item => item === target)
    let next: number
    if (key === 'Home') next = 0
    else if (key === 'End') next = items.length - 1
    else if (key === 'ArrowDown' || (horizontal && key === 'ArrowRight')) next = index + 1
    else if (key === 'ArrowUp' || (horizontal && key === 'ArrowLeft')) next = index < 0 ? items.length - 1 : index - 1
    else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      event.preventDefault()
      if (inSub) back()
      else if (target.dataset.section) showSection(target.dataset.section as Section)
      return
    } else return
    event.preventDefault()
    if (!inSub) setSection(null)
    items[(next + items.length) % items.length]?.focus()
  }

  function branch(key: Section) {
    return <button type="button" role="menuitem" data-section={key} aria-haspopup="menu" tabIndex={-1}
      aria-expanded={key === section} aria-controls={key === section ? id + '-sub' : undefined}
      onPointerEnter={e => { if (e.pointerType === 'mouse') hover(key) }} onClick={() => showSection(key)}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden><path d="M4 8l6-4.5v9Z" /></svg>
      {sections[key]}
    </button>
  }
  function check(key: keyof typeof toggles) {
    const disabled = key === 'advanced' && !canAdd
    return <button type="button" role="menuitemcheckbox" aria-checked={value[key]} tabIndex={-1} disabled={disabled}
      title={disabled ? '只读视图无法添加任务或里程碑' : toggles[key][1]}
      onPointerEnter={e => { if (e.pointerType === 'mouse' && main.current?.contains(e.currentTarget)) hover(null) }}
      onClick={e => {
        cancelHover()
        if (main.current?.contains(e.currentTarget)) setSection(null)
        onChange({ ...value, [key]: !value[key] })
      }}>
      <Tick checked={value[key]} />{toggles[key][0]}
    </button>
  }
  function choice<K extends 'taskName' | 'skin' | 'mode'>(key: K, option: GanttViewOptions[K], label: string) {
    return <button type="button" role="menuitemradio" aria-checked={value[key] === option} aria-label={label}
      key={option} title={label} tabIndex={-1} onClick={() => { onChange({ ...value, [key]: option }); back() }}>
      {key === 'skin' ? <SkinIcon skin={option as GanttViewOptions['skin']} /> : label}
    </button>
  }

  return <>
    <button className="gantt-view-trigger" type="button" ref={trigger} aria-haspopup="menu" aria-expanded={!!open}
      aria-controls={open ? id : undefined} onKeyDown={e => {
        if (open) { keys(e); return }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        focusRequest.current = e.key === 'ArrowUp' ? 'last' : 'first'
        setOpen('menu')
      }} onClick={e => {
        if (open) close()
        else {
          e.currentTarget.focus({ preventScroll: true })
          focusRequest.current = e.detail === 0 ? 'first' : null
          setOpen('menu')
        }
      }}>视图<WorkspaceIcon name="down" size={14} /></button>
    {open && createPortal(<div onKeyDown={keys} data-plan-busy="true">
      {open === 'menu' ? <div ref={main} className="gv-menu" role="menu" aria-label="甘特图视图" id={id} inert={narrow && !!section}>
        {branch('taskName')}
        {branch('completed')}
        <div role="separator" />
        {check('avatars')}
        {check('today')}
        {check('daysOff')}
        {check('advanced')}
        {check('weekdays')}
        <div role="separator" />
        {branch('skin')}
        {branch('mode')}
        {((indicators && onIndicatorsChange) || renderLayouts) && <div role="separator" />}
        {indicators && onIndicatorsChange && branch('markers')}
        {renderLayouts && <button type="button" role="menuitem" aria-haspopup="dialog" tabIndex={-1} data-view-layouts
          onPointerEnter={e => { if (e.pointerType === 'mouse') hover(null) }} onClick={() => showLayouts(false)}>
          <WorkspaceIcon name="template" size={16} />常用布局
        </button>}
      </div> : <div ref={main} className="gv-layout" role="dialog" aria-label="常用布局" id={id}>
        <header>
          <button type="button" aria-label="返回视图" autoFocus={open === 'layouts'} onClick={() => {
            focusRequest.current = 'layouts'
            setOpen('menu')
          }}><WorkspaceIcon name="down" size={16} /></button>
          <h2>常用布局</h2>
          <button type="button" aria-label="关闭常用布局" onClick={() => close()}><WorkspaceIcon name="close" size={18} /></button>
        </header>
        <div className="gv-layout-body">{renderLayouts?.(open === 'saveAs')}</div>
      </div>}
      {section && <div ref={sub} role="menu" aria-label={sections[section]} id={id + '-sub'}
        className="gv-menu gv-sub" onPointerEnter={cancelHover} data-stack={narrow || undefined}>
        {narrow && <button type="button" role="menuitem" data-back tabIndex={-1} onClick={back}>‹　返回视图</button>}
        {section === 'taskName' && NAME_PLACEMENTS.map(key => choice('taskName', key, placements[key]))}
        {section === 'completed' && <>{check('strikeCompleted')}{check('fadeCompleted')}</>}
        {section === 'skin' && <div role="group" className="gv-skins">{GRID_SKINS.map(key => choice('skin', key, skins[key]))}</div>}
        {section === 'mode' && VIEW_MODES.map(key => choice('mode', key, modes[key]))}
        {section === 'markers' && indicators && onIndicatorsChange && <>
          {INDICATOR_META.map(({ key, label }) => <button type="button" role="menuitemcheckbox" key={key}
            aria-checked={!!indicators[key]} tabIndex={-1} onClick={() => onIndicatorsChange({ ...indicators, [key]: !indicators[key] })}>
            <Tick checked={!!indicators[key]} />{label}
          </button>)}
          {renderLayouts && canSaveLayout && <>
            <div role="separator" />
            <button type="button" role="menuitem" aria-haspopup="dialog" tabIndex={-1} data-save-layout onClick={() => showLayouts(true)}>
              <WorkspaceIcon name="template" size={16} />保存为常用布局
            </button>
          </>}
        </>}
      </div>}
    </div>, document.body)}
  </>
}
