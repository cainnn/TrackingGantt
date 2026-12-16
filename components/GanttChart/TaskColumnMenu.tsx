'use client'

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import WorkspaceIcon from '../WorkspaceIcon'

type Props<K extends string> = {
  initialOpen?: boolean
  triggerLabel?: string
  fieldActions?: (close: () => void) => ReactNode
  columns: { key: K; label: string; group?: string }[]
  selected: K[]
  onChange: (columns: K[]) => void
  shortcuts?: { label: string; keys: K[]; icon?: 'people' }[]
}
export default function TaskColumnMenu<K extends string>({ initialOpen, columns, selected, onChange, triggerLabel, fieldActions, shortcuts }: Props<K>) {
  const heading = fieldActions ? '自定义字段' : '任务显示列'
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const width = fieldActions ? 306 : 240
  const open = useCallback(() => {
    const rect = button.current!.getBoundingClientRect()
    const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 220))
    setPosition({ top, left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)) })
  }, [width])
  useLayoutEffect(() => {
    if (!initialOpen) return
    button.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    open()
  }, [initialOpen, open])
  useEffect(() => {
    if (!position) return
    menu.current?.querySelector('select')?.focus({ preventScroll: true })
    const close = (event: MouseEvent) => { if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) setPosition(null) }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { setPosition(null); button.current?.focus() } }
    const resize = () => setPosition(null)
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key); window.addEventListener('resize', resize)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); window.removeEventListener('resize', resize) }
  }, [position])
  return <>
    <button ref={button} type="button" className={triggerLabel ? "list-view-options" : "task-column-add"} title={triggerLabel ?? "添加或隐藏任务列"} aria-label={triggerLabel ?? "添加或隐藏任务列"} aria-expanded={!!position} aria-haspopup="dialog" onClick={() => {
      if (position) return setPosition(null)
      open()
    }}>{fieldActions && <WorkspaceIcon name="fields" size={16}/>}{triggerLabel ?? '＋'}</button>
    {position && createPortal(<div ref={menu} role="dialog" aria-label={heading} className={'task-column-menu'+(fieldActions?' list-field-menu':'')} style={{ ...position, maxHeight: Math.max(120, window.innerHeight - position.top - 12) }}>
      <header><strong>{heading}</strong><button type="button" aria-label={'关闭'+heading} onClick={() => { setPosition(null); button.current?.focus() }}>×</button></header>
      {fieldActions?.(() => { setPosition(null); button.current?.focus() })}
      <p>{fieldActions ? columns.length ? '勾选要在列表显示的字段' : '还没有可显示的自定义字段' : '任务名称始终显示'}</p>
      {!fieldActions && <button type="button" className="task-column-reset" onClick={() => onChange([])}>仅显示任务名称</button>}
      {shortcuts?.map(({ label, keys, icon }) => {
        const active = keys.every(key => selected.includes(key))
        return <button key={label} type="button" className="task-column-shortcut" aria-pressed={active}
          onClick={() => onChange(active ? selected.filter(key => !keys.includes(key)) : [...new Set([...selected, ...keys])])}>
          {icon ? <WorkspaceIcon name={icon} size={18}/> : <span aria-hidden="true" />}{label}
        </button>
      })}
      {columns.length>0 && <div className="column-selection-actions"><button type="button" onClick={()=>onChange([...new Set([...selected,...columns.map(c=>c.key)])])}>全选</button>
        <button type="button" onClick={()=>onChange([...selected.filter(key=>!columns.some(c=>c.key===key)),...columns.filter(c=>!selected.includes(c.key)).map(c=>c.key)])}>反选</button></div>}
      {columns.map((col,i) => <Fragment key={col.key}>
        {col.group && col.group!==columns[i-1]?.group && <h3 className="task-column-group">{col.group}</h3>}
        <label><input type="checkbox" checked={selected.includes(col.key)} onChange={e => onChange(e.target.checked ? [...selected, col.key] : selected.filter(key => key !== col.key))} />{col.label}</label></Fragment>)}
    </div>, document.body)}
  </>
}
