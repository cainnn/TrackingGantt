import type { Task } from '../types'
import { boardStage, type TaskMeta } from './projectWorkspace'
import { computeTimeBasedPercent } from './projectProgress'
export interface WorkspaceFilters { assignee: string; stage: string; type: 'all' | 'task' | 'milestone'; progress: 'all' | 'notstarted' | 'started' | 'completed' }
export const emptyFilters = (): WorkspaceFilters => ({ assignee: '', stage: '', type: 'all', progress: 'all' })
export function matchesWorkspaceFilters(task: Task, filters: WorkspaceFilters, meta: Record<string, TaskMeta>, statusDate: string | null): boolean {
  if (task.is_deleted) return false
  if (filters.assignee) {
    const names=meta[task.id]?.people?.map(p=>p.username)??(task.assignee?[task.assignee]:[])
    if (!(names.length?names:['未分配']).includes(filters.assignee)) return false
  }
  if (filters.stage && boardStage(task, meta, statusDate) !== filters.stage) return false
  if (filters.type !== 'all' && task.is_milestone !== (filters.type === 'milestone')) return false
  const p = computeTimeBasedPercent(task, statusDate)
  return filters.progress === 'all' || (filters.progress === 'completed' ? p >= 100 : filters.progress === 'started' ? p > 0 && p < 100 : p <= 0)
}
export const TIMELINE_ZOOM = [3, 7, 14, 28, 56, 240, 720, 1440] as const
export function clampTimelineZoom(width: number): number { return Math.max(3, Math.min(1440, Number.isFinite(width) ? width : 28)) }
export function timelineScale(width: number): string { return width >= 240 ? '小时' : width >= 14 ? '天' : width >= 7 ? '周' : '月' }
export function normalizeWorkspaceFilters(value: unknown): WorkspaceFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as WorkspaceFilters
  if (typeof v.assignee !== 'string' || v.assignee.length > 100 || !['', 'open', 'in_progress', 'done', 'closed'].includes(v.stage) || !['all','task','milestone'].includes(v.type) || !['all','notstarted','started','completed'].includes(v.progress)) return null
  return { assignee:v.assignee, stage:v.stage, type:v.type, progress:v.progress }
}
