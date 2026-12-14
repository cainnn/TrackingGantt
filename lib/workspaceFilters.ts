import type { ProgressMode, Task } from '../types'
import { assignedNames, boardStage, workspaceProgress, type TaskMeta } from './projectWorkspace'
export interface WorkspaceFilters {
  assignee: string
  stage: string
  type: 'all' | 'task' | 'milestone'
  progress: 'all' | 'notstarted' | 'started' | 'completed'
  criticalOnly?: boolean
}
export const emptyFilters = (): WorkspaceFilters => ({ assignee: '', stage: '', type: 'all', progress: 'all' })
export function workspaceFilterCount(value: WorkspaceFilters) {
  return [value.assignee, value.stage, value.type !== 'all', value.progress !== 'all', value.criticalOnly].filter(Boolean).length
}
export function matchesWorkspaceFilters(task: Task, filters: WorkspaceFilters, meta: Record<string, TaskMeta>, statusDate: string | null, mode: ProgressMode = 'auto', criticalTasks?: ReadonlySet<string>, settings?: import('./projectSettings').ProjectSettings | null): boolean {
  if (task.is_deleted) return false
  if (filters.criticalOnly && !criticalTasks?.has(task.id)) return false
  if (filters.assignee) {
    const names=assignedNames(task, meta[task.id])
    if (!(names.length?names:['未分配']).includes(filters.assignee)) return false
  }
  if (filters.stage && boardStage(task, meta, statusDate, mode, settings) !== filters.stage) return false
  if (filters.type !== 'all' && task.is_milestone !== (filters.type === 'milestone')) return false
  const p = workspaceProgress(task, meta, statusDate, mode, settings)
  return filters.progress === 'all' || (filters.progress === 'completed' ? p >= 100 : filters.progress === 'started' ? p > 0 && p < 100 : p <= 0)
}
export const TIMELINE_ZOOM = [3, 7, 14, 28, 56, 240, 720, 1440] as const
export function clampTimelineZoom(width: number): number { return Math.max(3, Math.min(1440, Number.isFinite(width) ? width : 28)) }
export function taskDragStep(width:number, minuteProject:boolean) {
  if(minuteProject) return 60
  return width>=240 ? 60 : 1440
}
export function timelineScale(width: number): string { return width >= 240 ? '小时' : width >= 14 ? '天' : width >= 7 ? '周' : '月' }
export function normalizeWorkspaceFilters(value: unknown): WorkspaceFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as WorkspaceFilters
  if (typeof v.assignee !== 'string' || v.assignee.length > 100 || !['', 'open', 'in_progress', 'done', 'closed'].includes(v.stage) || !['all','task','milestone'].includes(v.type) || !['all','notstarted','started','completed'].includes(v.progress)) return null
  if (v.criticalOnly !== undefined && typeof v.criticalOnly !== 'boolean') return null
  return { assignee:v.assignee, stage:v.stage, type:v.type, progress:v.progress, ...(v.criticalOnly ? { criticalOnly: true } : {}) }
}
