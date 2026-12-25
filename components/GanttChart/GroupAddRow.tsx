'use client'

import { useRef, useState, type CSSProperties } from 'react'
import type { Task } from '@/types'

export type GroupEditor = { parentId: string | null; milestone: boolean }

interface Props {
  parent: Task | null
  level: number
  top: number
  height: number
  adjacent: boolean
  sequence: string | null
  disabled: boolean
  editor: GroupEditor | null
  onEdit: (editor: GroupEditor | null) => void
  onCreate: (name: string, again: boolean) => boolean
  onPersonalCreate?: () => void
}

export default function GroupAddRow({ parent, level, top, height, adjacent, sequence, disabled, editor, onEdit, onCreate, onPersonalCreate }: Props) {
  const [name, setName] = useState('')
  const row = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const kind = editor?.milestone ? '里程碑' : '任务'
  // Nested groups can end together and even share a name.
  const owner = parent && adjacent && sequence ? `${sequence} ${parent.name}` : parent?.name ?? '当前项目'
  function open(milestone: boolean) {
    setName('')
    onEdit({ parentId: parent?.id ?? null, milestone })
  }
  function cancel() {
    const button = editor?.milestone ? 'milestone' : 'task'
    onEdit(null)
    requestAnimationFrame(() => row.current?.querySelector<HTMLButtonElement>(`[data-add-kind="${button}"]`)?.focus({ preventScroll: true }))
  }

  return <div ref={row} data-group-add={parent?.id ?? 'root'} role="group" aria-label={`在「${owner}」末尾新增`}
    className="group-add-row" style={{ top, height, '--child-level': level + 1 } as CSSProperties}
    onCopy={e => e.stopPropagation()} onPaste={e => e.stopPropagation()}
    onKeyDown={e => {
      e.stopPropagation()
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (editor && e.key === 'Escape') { e.preventDefault(); cancel() }
      if (editor && e.key === 'Enter' && e.target === input.current) {
        e.preventDefault()
        if (disabled || e.repeat) return
        if (name === '') { cancel(); return }
        if (name.trim() && onCreate(name.trim(), true)) {
          setName('')
          requestAnimationFrame(() => input.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
        }
      }
    }}>
    {editor ? <form className="group-add-form" onSubmit={e => {
      e.preventDefault()
      if (!disabled && name.trim()) onCreate(name.trim(), false)
    }}>
      <input ref={input} autoFocus autoComplete="off" maxLength={255} value={name} onChange={e => setName(e.target.value)}
        placeholder={kind + '名称'} aria-label={`在「${owner}」中添加的${kind}名称`}
        title={`添加到「${owner}」，回车连续添加，留空回车或按 Esc 结束`} />
      <button type="submit" title={`确认添加${kind}`} aria-label={`确认添加${kind}`} disabled={disabled || !name.trim()}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m2.5 8 3.5 3.5 7.5-8" /></svg>
      </button>
      <button type="button" title="取消" aria-label="取消新增" onClick={cancel}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 3.5 9 9m-9 0 9-9" /></svg>
      </button>
    </form> : <div className="group-add-actions">
      <button type="button" data-add-kind="task" className={onPersonalCreate?'personal-task-add':undefined}
        disabled={disabled} onClick={() => onPersonalCreate?onPersonalCreate():open(false)}
        title={`在「${owner}」中添加任务`}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.6" /><path d="M8 4.5v7M4.5 8h7" /></svg>
        {onPersonalCreate?'新增任务':'添加任务'}
      </button>
      {!onPersonalCreate&&<><span aria-hidden="true" />
      <button type="button" data-add-kind="milestone" disabled={disabled} onClick={() => open(true)}
        title={`在「${owner}」中添加里程碑`}>添加里程碑</button></>}
      {parent && <small title={owner} data-number={sequence ?? undefined} data-adjacent={adjacent || undefined} aria-hidden="true">{owner}</small>}
    </div>}
  </div>
}
