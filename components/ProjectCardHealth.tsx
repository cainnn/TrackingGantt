'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { PROJECT_HEALTH, type ProjectHealth } from '@/lib/projectWorkspace'

const statuses = Object.keys(PROJECT_HEALTH) as ProjectHealth[]

export default function ProjectCardHealth({ value = 'none', disabled, onChange }: {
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
      <span>项目状态</span>
      <button ref={trigger} type="button" className="card-health-trigger" disabled={disabled}
        aria-label={`项目状态，${current.label}`} aria-expanded={open && !disabled} aria-controls={id}
        style={{ backgroundColor: current.color, color: current.text }} onClick={() => setOpen(!open)}>
        {current.label}{!disabled && <span aria-hidden="true">{open ? '▴' : '▾'}</span>}
      </button>
    </div>
    {open && !disabled && <div id={id} role="group" aria-label="选择项目状态" className="card-health-options">
      {statuses.map(key => <button key={key} type="button" aria-pressed={key === value} onClick={() => {
        close()
        if (key !== value) onChange(key)
      }}><i aria-hidden="true" style={{ backgroundColor: PROJECT_HEALTH[key].color }} />
        {PROJECT_HEALTH[key].label}{key === value && <span aria-hidden="true">✓</span>}
      </button>)}
    </div>}
  </div>
}
