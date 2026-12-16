'use client'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import WorkspaceIcon from '../WorkspaceIcon'

// This control only changes the local chart overlay. Baseline changes still
// go through PlanBaselinePanel, the draft, and the usual save review.
export default function ChartBaselineButton({ active, content }: {
  active: boolean
  content: (close: () => void) => ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const panelId = useId()
  function close() {
    setOpen(false)
    button.current?.focus({preventScroll:true})
  }
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      e.preventDefault()
      close()
    }
    const fit = () => {
      const panel = popup.current
      if (panel) panel.style.maxHeight = Math.max(100, innerHeight - panel.getBoundingClientRect().top - 12) + 'px'
    }
    fit()
    popup.current?.focus({preventScroll:true})
    document.addEventListener('pointerdown',outside)
    document.addEventListener('focusin',outside)
    document.addEventListener('keydown',escape)
    window.addEventListener('resize',fit)
    return () => {
      document.removeEventListener('pointerdown',outside)
      document.removeEventListener('focusin',outside)
      document.removeEventListener('keydown',escape)
      window.removeEventListener('resize',fit)
    }
  },[open])
  return <div className="chart-baseline-control" ref={root}>
    <button type="button" ref={button} aria-label="基线" title="基线 · 对照当前计划与已保存的排期" aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? panelId : undefined} data-active={active || undefined} onClick={()=>setOpen(v=>!v)}>
      <svg aria-hidden="true" viewBox="0 0 18 18" width="17" height="17" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 2h6M9 2v14M2 6v7h5M16 6v7h-5M4.5 7v3m2-2v2m5-2v2m2-3v3"/>
      </svg>
    </button>
    {open && <div id={panelId} ref={popup} role="dialog" aria-label="基线对照" tabIndex={-1}>
      <header>基线<button type="button" aria-label="关闭基线对照" onClick={close}><WorkspaceIcon name="close" size={16}/></button></header>
      {content(close)}
    </div>}
  </div>
}
