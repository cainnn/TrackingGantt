'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from 'react-redux'
import type { RootState } from '@/store'
import { beginProgressUpdate, finishProgressUpdate, type ProgressUpdate } from '@/store/draftHistory'
import { authFetch } from './authFetch'
import { emptyWorkspace, type WorkspaceData, type ProjectHealth, type Resource, type TaskMeta } from '../projectWorkspace'
export type WorkspacePatch = {action:'people';taskId:string;virtual?:{id:string;quantity:number}[];resourceRevision?:number;people:{userId:string;hours:number}[]} | { action: 'health'; health: ProjectHealth } | { action: 'task'; taskId: string; patch: TaskMeta } | { action: 'resources'; resources: Resource[] }
export function useWorkspace(projectId: string, enabled: boolean) {
  const store = useStore<RootState>()
  const [data, setData] = useState<WorkspaceData>(emptyWorkspace)
  const [health, setHealth] = useState<ProjectHealth>('none')
  const [members, setMembers] = useState<{ id: string; username: string; role: string }[]>([])
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const ref = useRef(data), busy = useRef(false), loaded = useRef(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setLoading(true); loaded.current = false
    authFetch(`/api/projects/${projectId}/workspace`).then(async r => {
      const json = await r.json(); if (!r.ok || !json.ok) throw new Error(json.error ?? '加载工作区失败')
      if (!cancelled) { ref.current = json.value; setData(json.value); setHealth(json.value.health); setMembers(json.value.members ?? []); setError(''); loaded.current = true }
    }).catch(e => { if (!cancelled) setError(e.message) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [projectId, enabled, reload])
  const save = useCallback(async (patch: WorkspacePatch) => {
    if (busy.current || !loaded.current) return false
    busy.current = true; setSaving(true); setError('')
    let reporting = false, progress: ProgressUpdate | undefined
    try {
      const state = store.getState()
      const progressMode = state.project.currentProject?.progress_mode ?? 'auto'
      const changingStage = patch.action === 'task' && !!patch.patch.stage
      let expectedPercent: number | undefined
      if (changingStage && progressMode === 'manual') {
        const { draft } = state
        if (draft.saving || draft.uncertain || draft.pendingScheduleEdit || draft.projectId !== projectId ||
            draft.baseline?.progressMode !== 'manual' || state.tasks.viewSnapshot) {
          throw new Error('请先完成当前计划的保存或核对。')
        }
        const saved = draft.baseline.tasks.find(t => t.id === patch.taskId)
        const task = state.tasks.tasks.find(t => t.id === patch.taskId)
        if (!saved || !task || task.percent_done !== saved.percent_done) throw new Error('请先保存此任务的完成比例，再更改流程状态。')
        expectedPercent = saved.percent_done ?? 0
        reporting = true
        store.dispatch(beginProgressUpdate())
      }
      const response = await authFetch(`/api/projects/${projectId}/workspace`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...patch, revision: ref.current.revision, ...(changingStage && { progressMode, expectedPercent }) }) })
      const json = await response.json(); if (!response.ok || !json.ok) throw new Error(json.error ?? '保存工作区失败')
      const { progress: update, ...saved } = json.value
      progress = update
      ref.current = saved; setData(saved); setHealth(saved.health); return true
    } catch (e) { setError((e as Error).message); return false }
    finally {
      if (reporting) store.dispatch(finishProgressUpdate({ projectId, progress }))
      busy.current = false; setSaving(false)
    }
  }, [projectId, store])
  return { data, health, members, loading, saving, error, ready: loaded.current, save, reload: () => setReload(n => n + 1) }
}
