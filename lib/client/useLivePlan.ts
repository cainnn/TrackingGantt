'use client'

import { useEffect, useRef, useState } from 'react'
import { useStore } from 'react-redux'
import type { RootState } from '@/store'
import type { DraftSnapshot } from '@/store/draftHistory'
import type { SaveBaseline } from '../clientSave'
import { decidePlanSync } from '../planSync'
import { canViewAllProjects } from '../projectAccessPolicy'
import { projectGrantKey, PROJECT_SCOPE_HEADER, workspaceKey, WORKSPACE_HEADER } from '../projectVisibility'
import { authFetch } from './authFetch'

export function useLivePlan(projectId: string, enabled: boolean, blocked: boolean, apply: (plan: SaveBaseline) => void) {
  const store = useStore<RootState>()
  const options = useRef({ blocked, apply })
  options.current = { blocked, apply }
  const [pending, setPending] = useState<SaveBaseline | null>(null)
  const [error, setError] = useState('')
  const [suspended, setSuspended] = useState<'removed'|'changed'|'session'|null>(null)
  const [checking, setChecking] = useState(false)
  const [updated, setUpdated] = useState(false)
  const checkRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!enabled) return
    setPending(null); setError(''); setSuspended(null)
    let closed = false, inFlight = false, pointerDown = false
    let cached: { plan: SaveBaseline; source: DraftSnapshot | null } | null = null
    let controller: AbortController | null = null
    const interacting = () => options.current.blocked || pointerDown || !!document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')
      || [...document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"], .fixed.inset-0, [data-plan-busy="true"]')].some(el => el.getClientRects().length > 0)
    const settle = () => {
      if (!cached || closed) return
      const decision = decidePlanSync(store.getState(), projectId, cached.source, cached.plan, interacting())
      if (decision === 'defer') { setPending(cached.plan); return }
      setPending(null)
      if (decision === 'apply') { options.current.apply(cached.plan); setUpdated(true) }
      if (decision === 'stale' || decision === 'apply') cached = null
    }
    const check = async () => {
      if (closed || inFlight || document.visibilityState === 'hidden') return
      settle()
      const state = store.getState()
      if (state.draft.saving || state.draft.projectId !== projectId || !state.draft.baseline) return
      const source = state.draft.baseline
      inFlight = true; setChecking(true)
      controller = new AbortController()
      const timeout = window.setTimeout(() => controller?.abort(), 15000)
      try {
        const response = await authFetch(`/api/tasks/${projectId}?save_state=1`, {
          cache: 'no-store', signal: controller.signal,
          headers: cached?.plan.revision ? { 'If-None-Match': `"${cached.plan.revision}"` } : {},
        })
        if (closed) return
        const actor = state.auth.user
        const current = state.project.currentProject
        const account = response.headers.get(WORKSPACE_HEADER)
        const grant = response.headers.get(PROJECT_SCOPE_HEADER)
        const suspend = (reason:'changed'|'removed'|'session') => {
          cached = null
          setPending(null)
          setSuspended(reason)
        }
        if (response.status===401 || response.status===410) return suspend('session')
        if (actor?.teamId && account && account!==workspaceKey(actor)) return suspend('changed')
        if (response.status === 404 || response.status === 403) {
          // Owners can restore archives. Other users must stop viewing the old plan.
          if (!actor?.teamId || !canViewAllProjects(actor)) return suspend('removed')
          cached = null
          setPending(null)
          setError('项目已归档、已删除或访问权限已变化。当前页面内容已保留，请返回所有项目核对。')
          return
        }
        // Even a 304 can carry a different grant for an unchanged plan.
        if (actor?.teamId && current && grant && grant!==projectGrantKey(current)) return suspend('changed')
        if (response.status !== 304) {
          const data = await response.json()
          if (!response.ok || !data.ok || !Array.isArray(data.value?.tasks) || !Array.isArray(data.value?.dependencies)
            || !Array.isArray(data.value?.lines) || !/^[a-f0-9]{64}$/.test(data.value?.revision ?? '')) throw new Error('无法获取更新')
          if (current?.project_right==='limited') {
            const visible = new Set<string>(data.value.tasks.map((t:{id:string})=>t.id))
            if (source.tasks.some(t=>!visible.has(t.id))) return suspend('changed')
          }
          cached = { plan: data.value, source }
        }
        if (closed) return
        setSuspended(null); setError(''); settle()
      } catch {
        if (!closed) setError('同步暂时中断，当前内容已保留；可重试，网络恢复后会自动检查。')
      } finally {
        window.clearTimeout(timeout); inFlight = false
        if (!closed) setChecking(false)
      }
    }
    const refresh = () => { void check() }
    const down = () => { pointerDown = true }
    const up = () => { pointerDown = false }
    const blur = () => { pointerDown = false }
    checkRef.current = refresh
    const interval = window.setInterval(refresh, 10000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', refresh)
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    document.addEventListener('mousedown', down, true)
    document.addEventListener('mouseup', up, true)
    refresh()
    return () => {
      closed = true; controller?.abort(); window.clearInterval(interval); checkRef.current = () => {}
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener('focus', refresh); window.removeEventListener('online', refresh); window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', refresh)
      document.removeEventListener('pointerdown', down, true); document.removeEventListener('pointerup', up, true); document.removeEventListener('pointercancel', up, true)
      document.removeEventListener('mousedown', down, true); document.removeEventListener('mouseup', up, true)
    }
  }, [projectId, enabled, store])
  return { pending, suspended, error, checking, updated, check: () => checkRef.current() }
}
