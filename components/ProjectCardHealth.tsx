'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { PROJECT_HEALTH, type ProjectHealth } from '@/lib/projectWorkspace'

import WorkspaceIcon from './WorkspaceIcon'

const statuses = Object.keys(PROJECT_HEALTH) as ProjectHealth[]

export default function ProjectCardHealth({ value = 'none', disabled, onChange, basis, manual }: {
  basis: string
  manual: boolean
  value?: ProjectHealth
  disabled: boolean
  onChange: (value: ProjectHealth) => void
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const current = PROJECT_HEALTH[value] ?? PROJECT_HEALTH.none

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  return <div ref={root} className="card-health" onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false)
  }} onKeyDown={e => {
    if (open && e.key === 'Escape') { e.preventDefault(); close() }
  }}>
    <div className="card-health-heading">
      <span className="card-progress-basis"><WorkspaceIcon name={manual ? 'edit' : 'calendar'} size={15} />{basis}</span>
      <button ref={trigger} type="button" className="card-health-trigger" disabled={disabled}
        aria-label={`项目状态，${current.label}`} aria-expanded={open && !disabled} aria-controls={id}
        data-health={value} title="项目状态" onClick={() => setOpen(!open)}>
        <i className="health-dot" aria-hidden="true" />{current.label}{!disabled && <WorkspaceIcon name="down" size={13} />}
      </button>
    </div>
    {open && !disabled && <div id={id} role="group" aria-label="选择项目状态" className="card-health-options">
      {statuses.map(key => <button key={key} type="button" aria-pressed={key === value} onClick={() => {
        close()
        if (key !== value) onChange(key)
      }}><i aria-hidden="true" className="health-dot" data-health={key} />
        {PROJECT_HEALTH[key].label}{key === value && <WorkspaceIcon name="check" size={15} />}
      </button>)}
    </div>}
  </div>
}
