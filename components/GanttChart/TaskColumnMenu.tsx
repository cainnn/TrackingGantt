'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

type Props<K extends string> = { triggerLabel?: string; columns: { key: K; label: string }[]; selected: K[]; onChange: (columns: K[]) => void }
export default function TaskColumnMenu<K extends string>({ columns, selected, onChange, triggerLabel }: Props<K>) {
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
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
    {position && createPortal(<div ref={menu} role="dialog" aria-label="任务显示列" className="task-column-menu" style={{ ...position, maxHeight: Math.max(120, window.innerHeight - position.top - 12) }}>
      <header><strong>任务显示列</strong><button type="button" aria-label="关闭任务显示列" onClick={() => { setPosition(null); button.current?.focus() }}>×</button></header>
      <p>任务名称始终显示</p>
      <button type="button" className="task-column-reset" onClick={() => onChange([])}>仅显示任务名称</button>
      <div className="column-selection-actions"><button type="button" onClick={()=>onChange([...new Set([...selected,...columns.map(c=>c.key)])])}>全选</button>
        <button type="button" onClick={()=>onChange([...selected.filter(key=>!columns.some(c=>c.key===key)),...columns.filter(c=>!selected.includes(c.key)).map(c=>c.key)])}>反选</button></div>
      {columns.map(col => <label key={col.key}><input type="checkbox" checked={selected.includes(col.key)} onChange={e => onChange(e.target.checked ? [...selected, col.key] : selected.filter(key => key !== col.key))} />{col.label}</label>)}
    </div>, document.body)}
  </>
}
