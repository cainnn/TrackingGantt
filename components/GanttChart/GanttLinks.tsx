'use client'

import { useId, useLayoutEffect, useRef, useState } from 'react'
import { authFetch } from '@/lib/client/authFetch'
import { copyProjectLink, copyText } from '@/lib/client/projectLinks'
import WorkspaceIcon from '../WorkspaceIcon'

type Props = { projectId: string; readOnly: boolean; historical: boolean; dirty: boolean }

function TemporaryLink({ projectId }: { projectId: string }) {
  const [link, setLink] = useState<{ url: string; expires: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const section = useRef<HTMLElement>(null)
  const request = useRef<AbortController | null>(null)

  useLayoutEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (!link) return
    const timer = window.setTimeout(() => setLink(null), link.expires - Date.now())
    return () => window.clearTimeout(timer)
  }, [link])

  async function copy() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    try {
      let current = link
      if (!current || current.expires <= Date.now()) {
        const response = await authFetch('/api/share-links', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId }), signal: controller.signal,
        })
        const data = await response.json()
        const expires = Date.parse(data.value?.expiresAt)
        if (!response.ok || !data.ok || !data.value?.code || !Number.isFinite(expires)) {
          throw new Error(data.error || '创建分享链接失败，请重试。')
        }
        if (controller.signal.aborted) return
        current = { url: window.location.origin + '/share/' + data.value.code, expires }
        setLink(current)
      }
      const ok = await copyText(current.url, section.current)
      if (!controller.signal.aborted) setCopied(ok)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '创建分享链接失败，请重试。')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <section ref={section}>
    <h4><WorkspaceIcon name="history" size={16} />临时链接 <small>1 小时有效</small></h4>
    <p>任何持有链接的人都能免登录查看和编辑此项目。请只发给可信的人。</p>
    <button type="button" className="chart-share-link" disabled={busy} aria-label="复制一小时分享链接" onClick={copy}>
      {busy ? '正在复制…' : link ? '再次复制' : '创建并复制'}
    </button>
    {error && <p role="alert">{error}</p>}
    {link && !busy && !copied && <input aria-label="手动复制临时链接" readOnly value={link.url} autoFocus
      onFocus={e => e.currentTarget.select()} />}
    {link && !busy && <p role="status">{copied ? '已复制' : '请手动复制'}，有效至 {new Date(link.expires).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</p>}
  </section>
}

export default function GanttLinks({ projectId, readOnly, historical, dirty }: Props) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const leaveTimer = useRef<number | undefined>(undefined)
  const [mode, setMode] = useState<'hint' | 'panel' | null>(null)
  const open = mode === 'panel'
  function dismiss() {
    trigger.current?.focus({ preventScroll: true })
    setMode(null)
  }

  useLayoutEffect(() => {
    if (!mode) return
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setMode(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      if (open || root.current?.contains(document.activeElement)) dismiss()
      else setMode(null)
    }
    const fit = () => {
      const el = panel.current
      if (el) el.style.maxHeight = Math.max(0, window.innerHeight - el.getBoundingClientRect().top - 8) + 'px'
    }
    fit()
    panel.current?.querySelector<HTMLButtonElement>('.chart-member-link')?.focus({ preventScroll: true })
    window.addEventListener('resize', fit)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      window.clearTimeout(leaveTimer.current)
      window.removeEventListener('resize', fit)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [mode, open])

  return <div className="chart-link-control" ref={root} data-open={open || undefined}
    onPointerEnter={() => window.clearTimeout(leaveTimer.current)}
    onPointerMove={e => {
      // A toolbar resize can move this icon under a stationary pointer.
      if (!mode && e.pointerType === 'mouse' && (e.movementX || e.movementY)) setMode('hint')
    }}
    onPointerLeave={() => {
      // A diagonal path to the help action briefly crosses the toolbar.
      if (mode === 'hint' && !root.current?.querySelector(':focus-visible')) {
        leaveTimer.current = window.setTimeout(() => setMode(null), 240)
      }
    }}>
    <button type="button" ref={trigger} className="chart-project-link" aria-label="共享链接"
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
      aria-describedby={mode === 'hint' ? id + '-tip' : undefined}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible') && !open) setMode('hint') }}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setMode('panel') } }}
      onClick={() => open ? dismiss() : setMode('panel')}>
      <WorkspaceIcon name="link" size={16} />
    </button>
    {mode === 'hint' && <div className="chart-link-hint">
      <div><span role="tooltip" id={id + '-tip'}>{readOnly
        ? '复制项目链接，只有已获授权的成员可以打开。'
        : '共享项目链接。持有临时链接的人可免登录查看和编辑甘特图。'}</span>
        <button type="button" onClick={() => setMode('panel')}>了解更多</button>
      </div>
    </div>}
    {open && <div className="chart-link-panel" role="dialog" aria-label="共享链接" data-plan-busy="true" id={id} ref={panel}>
      <header>共享链接<button type="button" aria-label="关闭共享链接" onClick={dismiss}><WorkspaceIcon name="close" size={18} /></button></header>
      {(historical || dirty) && <p className="chart-link-notice">{historical
        ? '链接打开当前已保存的计划，不包含这个历史版本。'
        : '链接打开已保存的计划，不包含未保存的更改。'}</p>}
      <section>
        <h4><WorkspaceIcon name="lock" size={16} />成员链接</h4>
        <p>仅已获授权的项目成员登录后可打开。</p>
        <button type="button" className="chart-member-link" onClick={() => { dismiss(); void copyProjectLink(projectId) }}>复制项目链接</button>
      </section>
      {!readOnly && <TemporaryLink projectId={projectId} />}
    </div>}
  </div>
}
