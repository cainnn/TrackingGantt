'use client'

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** Keep infrequent commands out of the chart's vertical layout. */
export default function ToolbarMoreTools({ children }: { children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || !panel.current) return
    const popup = panel.current
    const fit = () => {
      popup.style.maxHeight = Math.max(0, window.innerHeight - popup.getBoundingClientRect().top - 10) + 'px'
    }
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || popup.querySelector('[role="menu"]')) return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
    }
    fit()
    window.addEventListener('resize', fit)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('resize', fit)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return <div ref={root} className="toolbar-overflow">
    <button ref={trigger} type="button" aria-expanded={open} aria-controls={open ? id : undefined}
      title="更多工具" aria-label="更多工具" className="chart-more-tools" onClick={() => setOpen(value => !value)}>
      <svg aria-hidden="true" viewBox="0 0 18 18" width="18" height="18" fill="currentColor">
        <circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/><circle cx="15" cy="9" r="1.5"/>
      </svg>
      <span>更多工具</span>
    </button>
    {open && <div ref={panel} id={id} role="group" aria-label="更多工具" data-toolbar-row="extra" className="chart-extra-tools"
      onClick={event => {
        const button = (event.target as Element).closest('button')
        if (!button || button.disabled || button.closest('[data-keep-open]')) return
        // A dialog is mounted outside this popup. Close the overflow menu
        // in the same click so it cannot consume the dialog's first Escape.
        if (button.hasAttribute('aria-haspopup') && button.getAttribute('aria-haspopup') !== 'dialog') return
        setOpen(false)
      }}>
      {children}
    </div>}
  </div>
}
