'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from 'react-redux'
import type { RootState } from '@/store'
import { isHourlyProject } from '../projectPrecision'
import { projectScheduleProposal } from '../projectSchedule'
import { markDirty, setEditDescription, updateTasks } from '@/store/slices/tasksSlice'
import { beginProgressUpdate, labelDraftStep, finishProgressUpdate, type ProgressUpdate } from '@/store/draftHistory'
import { authFetch } from './authFetch'
import type {AssignedEnrollment,EnrollmentResult} from '../projectEnrollment'
import type {DailyHours,LoadMember} from '../workloadCalendar'
import { emptyWorkspace, type WorkspaceData, type ProjectHealth, type Resource, type TaskMeta } from '../projectWorkspace'
export type WorkspacePatch = {action:'people';taskId:string;enrollment?:AssignedEnrollment;keepLegacyName?:string;virtual?:{id:string;quantity:number;dailyHours?:DailyHours}[];resourceRevision?:number;people:{userId:string;hours:number;dailyHours?:DailyHours}[]} | { action: 'health'; health: ProjectHealth } | { action: 'task'; taskId: string; patch: TaskMeta; reportPercent?:number } | { action: 'resources'; resources: Resource[] }
export function useWorkspace(projectId: string, enabled: boolean, liveAssignments = false) {
  const store = useStore<RootState>()
  const [data, setData] = useState<WorkspaceData>(emptyWorkspace)
  const [health, setHealth] = useState<ProjectHealth>('none')
  const [members, setMembers] = useState<(LoadMember & {role:string;pending?:boolean;project_right?:import('../projectRights').ProjectRight})[]>([])
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState('')
  const ref = useRef(data), busy = useRef(false), loaded = useRef(false)
  const [reload, setReload] = useState(0)
  const resourceChanges = useRef(new Set<string>())
  const updateEstimates = useCallback((workspace: WorkspaceData, ids: Set<string>, roster:LoadMember[]) => {
    const { project: { currentProject: project }, draft, tasks } = store.getState()
    if (!ids.size || project?.id !== projectId || project.project_settings?.workloadMode !== 'estimate' ||
      tasks.viewSnapshot || draft.projectId !== projectId) return
    if (draft.uncertain || draft.saving || draft.pendingScheduleEdit) {
      setError('分配已更新，当前计划正在保存或核对，请核对工期。')
      return
    }
    const proposal = projectScheduleProposal(tasks.tasks, tasks.dependencies, {
      settings:project.project_settings, workspace, members:roster, isMinute:isHourlyProject(project.time_granularity),
    }, project.project_settings, ids)
    if (proposal.warnings.length) setError(proposal.warnings.slice(0,3).join(' '))
    if (!proposal.updates.length) return
    store.dispatch(labelDraftStep({ label:'按资源工时排期', directTaskIds:proposal.directTaskIds }))
    store.dispatch(updateTasks(proposal.updates))
    store.dispatch(markDirty(proposal.updates.map(t=>t.id)))
    for (const task of proposal.updates) store.dispatch(setEditDescription({taskId:task.id,description:'根据固定估算和资源容量调整日期'}))
  }, [projectId, store])
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setLoading(true); loaded.current = false
    authFetch(`/api/projects/${projectId}/workspace`).then(async r => {
      const json = await r.json(); if (!r.ok || !json.ok) throw new Error(json.error ?? '加载工作区失败')
      if (!cancelled) { ref.current = json.value; setData(json.value); setHealth(json.value.health); setMembers(json.value.members ?? []); setError(''); loaded.current = true
        const ids = resourceChanges.current
        resourceChanges.current = new Set()
        updateEstimates(json.value, ids, json.value.members??[])
      }
    }).catch(e => { if (!cancelled) setError(e.message) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [projectId, enabled, reload, updateEstimates])
  // Assignment-only changes do not necessarily change the visible plan revision.
  // Keep a contributor's workspace current without touching drafts or reports in flight.
  useEffect(() => {
    if (!liveAssignments || !enabled) return
    let cancelled = false, checking = false
    const sync = async () => {
      if (checking || document.hidden || busy.current || !loaded.current) return
      const prior = ref.current
      checking = true
      try {
        const r = await authFetch(`/api/projects/${projectId}/workspace`,{cache:'no-store'})
        const json = await r.json()
        if (cancelled || prior !== ref.current || !loaded.current || busy.current) return
        if (!r.ok || !json.ok) {
          if (r.status===403 || r.status===404) {
            loaded.current=false
            ref.current=emptyWorkspace();setData(ref.current);setMembers([])
            setError('项目权限已变化，请返回所有项目核对。')
          }
          return
        }
        const fresh = json.value
        if (fresh.revision !== prior.revision || JSON.stringify(fresh.taskMeta)!==JSON.stringify(prior.taskMeta)) {
          ref.current=fresh;setData(fresh);setMembers(fresh.members??[]);setHealth(fresh.health)
        }
      } catch { /* A temporary connection failure is retried on the next check. */ }
      finally { checking = false }
    }
    const timer = window.setInterval(sync,15000)
    window.addEventListener('focus',sync)
    document.addEventListener('visibilitychange',sync)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus',sync)
      document.removeEventListener('visibilitychange',sync)
    }
  },[projectId,enabled,liveAssignments,reload])
  const save = useCallback(async (patch: WorkspacePatch, onEnrolled?:(result:EnrollmentResult)=>void) => {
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
      // Activation links belong only in the immediate confirmation UI, never in
      // the project workspace, draft history or shared task data.
      const { progress: update, enrollment, members: roster, ...saved } = json.value
      if (roster) setMembers(roster)
      if (enrollment) onEnrolled?.(enrollment)
      progress = update
      const previous = ref.current
      ref.current = saved; setData(saved); setHealth(saved.health)
      if (patch.action === 'people' || (patch.action === 'task' && Object.hasOwn(patch.patch,'effortHours'))) {
        updateEstimates(saved, new Set([patch.taskId]), roster??members)
      } else if (patch.action === 'resources') {
        const changed = new Set(patch.resources.filter(r => {
          const old = previous.resources.find(p => p.name === r.name)
          return old?.hoursPerDay !== r.hoursPerDay || String(old?.workdays) !== String(r.workdays)
        }).map(r => r.name))
        for(const r of previous.resources)if(!patch.resources.some(v=>v.name===r.name))changed.add(r.name)
        const ids = store.getState().tasks.tasks.filter(t => {
          const people = saved.taskMeta[t.id]?.people as TaskMeta['people']
          return people ? people.some(p => changed.has(p.username)) : !!t.assignee && changed.has(t.assignee)
        }).map(t => t.id)
        updateEstimates(saved, new Set(ids), members)
      }
      return true
    } catch (e) { setError((e as Error).message); return false }
    finally {
      if (reporting) store.dispatch(finishProgressUpdate({ projectId, progress }))
      busy.current = false; setSaving(false)
    }
  }, [projectId, store, updateEstimates, members])
  const resourcesChanged = (ids: string[]) => {
    for (const id of ids) resourceChanges.current.add(id)
    setReload(n => n+1)
  }
  return { resourcesChanged, data, health, members, loading, saving, error, ready: loaded.current, save, reload: () => setReload(n => n + 1) }
}
