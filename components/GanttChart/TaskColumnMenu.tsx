'use client'

import { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

type Props<K extends string> = {
  triggerLabel?: string
  attributesOnly?: boolean
  onOpenTask?: () => void
  columns: { key: K; label: string; group?: string }[]
  selected: K[]
  onChange: (columns: K[]) => void
  shortcut?: { label: string; keys: K[] }
}
export default function TaskColumnMenu<K extends string>({ columns, selected, onChange, triggerLabel, attributesOnly, onOpenTask, shortcut }: Props<K>) {
  const heading = attributesOnly ? '自定义属性' : '任务显示列'
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const shortcutActive = shortcut?.keys.every(key => selected.includes(key))
  useEffect(() => {
    if (!position) return
    const close = (event: MouseEvent) => { if (!menu.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) setPosition(null) }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { setPosition(null); button.current?.focus() } }
    const resize = () => setPosition(null)
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key); window.addEventListener('resize', resize)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); window.removeEventListener('resize', resize) }
  }, [position])
  return <>
    <button ref={button} type="button" className={triggerLabel ? "list-view-options" : "task-column-add"} title={triggerLabel ?? "添加或隐藏任务列"} aria-label={triggerLabel ?? "添加或隐藏任务列"} aria-expanded={!!position} aria-haspopup="dialog" onClick={() => {
      if (position) return setPosition(null)
      const rect = button.current!.getBoundingClientRect()
      setPosition({ top: rect.bottom + 4, left: Math.max(8, Math.min(rect.right - 240, window.innerWidth - 248)) })
    }}>{triggerLabel ?? '＋'}</button>
    {position && createPortal(<div ref={menu} role="dialog" aria-label={heading} className="task-column-menu" style={{ ...position, maxHeight: Math.max(120, window.innerHeight - position.top - 12) }}>
      <header><strong>{heading}</strong><button type="button" aria-label={'关闭'+heading} onClick={() => { setPosition(null); button.current?.focus() }}>×</button></header>
      <p>{attributesOnly ? columns.length ? '勾选要显示为列的任务属性' : '当前项目尚无可显示的任务属性' : '任务名称始终显示'}</p>
      {!attributesOnly && <button type="button" className="task-column-reset" onClick={() => onChange([])}>仅显示任务名称</button>}
      {shortcut && <button type="button" className="task-column-shortcut" aria-pressed={shortcutActive}
        onClick={() => onChange(shortcutActive ? selected.filter(key => !shortcut.keys.includes(key))
          : [...new Set([...selected, ...shortcut.keys])])}>
        <span aria-hidden="true" />{shortcut.label}
      </button>}
      {columns.length>0 && <div className="column-selection-actions"><button type="button" onClick={()=>onChange([...new Set([...selected,...columns.map(c=>c.key)])])}>全选</button>
        <button type="button" onClick={()=>onChange([...selected.filter(key=>!columns.some(c=>c.key===key)),...columns.filter(c=>!selected.includes(c.key)).map(c=>c.key)])}>反选</button></div>}
      {columns.map((col,i) => <Fragment key={col.key}>
        {col.group && col.group!==columns[i-1]?.group && <h3 className="task-column-group">{col.group}</h3>}
        <label><input type="checkbox" checked={selected.includes(col.key)} onChange={e => onChange(e.target.checked ? [...selected, col.key] : selected.filter(key => key !== col.key))} />{col.label}</label></Fragment>)}
      {attributesOnly&&<button type="button" className="task-column-reset" disabled={!onOpenTask} title={onOpenTask?'打开任务的自定义属性':'先在列表中选择一项任务'}
        onClick={()=>{setPosition(null);onOpenTask?.()}}>查看所选任务属性</button>}
    </div>, document.body)}
  </>
}
