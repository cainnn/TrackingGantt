import type { ProgressMode, Task } from '../types'
import { assignedNames, boardStage, finishedStage, workspaceProgress, type TaskMeta, type TaskPriority, TASK_PRIORITIES } from './projectWorkspace'
import { explicitlyAssigned } from './projectRights'
import { activeScheduleTasks, scheduleMinute } from './scheduleAnalysis'
import type { ProjectSettings } from './projectSettings'
export interface WorkspaceFilters {
  assignee: string
  stage: string
  type: 'all' | 'task' | 'milestone'
  progress: 'all' | 'notstarted' | 'started' | 'completed'
  priority?: TaskPriority | ''
  onlyMine?: boolean
  criticalOnly?: boolean
  overdueOnly?: boolean
}
export const emptyFilters = (): WorkspaceFilters => ({ assignee: '', stage: '', type: 'all', progress: 'all' })
export function workspaceFilterCount(value: WorkspaceFilters) {
  return [value.assignee, value.stage, value.priority, value.type !== 'all', value.progress !== 'all', value.onlyMine, value.criticalOnly, value.overdueOnly].filter(Boolean).length
}
export function matchesWorkspaceFilters(task: Task, filters: WorkspaceFilters, meta: Record<string, TaskMeta>, statusDate: string | null, mode: ProgressMode = 'auto', criticalTasks?: ReadonlySet<string>, settings?: ProjectSettings | null, overdueTasks?: ReadonlySet<string>, userId?:string): boolean {
  if (filters.onlyMine && (!userId || !explicitlyAssigned(meta[task.id],userId))) return false
  if (filters.priority && (meta[task.id]?.priority ?? task.initialPriority ?? 'normal') !== filters.priority) return false
  if (task.is_deleted || (filters.overdueOnly && !overdueTasks?.has(task.id))) return false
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
export { TIMELINE_ZOOM, clampTimelineZoom, timelineScale } from './timelineScale'
export function taskDragStep(width:number, minuteProject:boolean) {
  if(minuteProject) return 60
  return width>=240 ? 60 : 1440
}
export function normalizeWorkspaceFilters(value: unknown): WorkspaceFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as WorkspaceFilters
  if (typeof v.assignee !== 'string' || v.assignee.length > 100 || !['', 'open', 'in_progress', 'done', 'closed'].includes(v.stage) || !['all','task','milestone'].includes(v.type) || !['all','notstarted','started','completed'].includes(v.progress)) return null
  if (v.priority !== undefined && v.priority !== '' && (typeof v.priority !== 'string' || !Object.hasOwn(TASK_PRIORITIES,v.priority))) return null
  if (v.assignee.includes('\0')) return null
  if (v.onlyMine !== undefined && typeof v.onlyMine !== 'boolean') return null
  if (v.criticalOnly !== undefined && typeof v.criticalOnly !== 'boolean') return null
  if (v.overdueOnly !== undefined && typeof v.overdueOnly !== 'boolean') return null
  return { assignee:v.assignee, stage:v.stage, type:v.type, progress:v.progress, ...(v.priority ? {priority:v.priority} : {}), ...(v.onlyMine ? { onlyMine:true } : {}), ...(v.criticalOnly ? { criticalOnly: true } : {}), ...(v.overdueOnly ? { overdueOnly: true } : {}) }
}

// The reference is midnight on the chosen day, or the exact minute in hourly
// projects. A task ending at the reference is due but has not passed it yet.
// Ordinary projects use the clock. Automatic projects use the visible cutoff.
export function overdueTaskIds(tasks: Task[], meta: Record<string, TaskMeta>, reference: string | null,
  mode: ProgressMode, settings?: ProjectSettings | null): Set<string> {
  const cutoff = scheduleMinute(reference)
  const result = new Set<string>()
  if (cutoff == null) return result
  const parents = new Set(tasks.filter(t => !t.is_deleted).map(t => t.parent_id))
  for (const t of activeScheduleTasks(tasks)) {
    if (parents.has(t.id)) continue
    const end = scheduleMinute(t.end_date)
    if (end == null || end >= cutoff) continue
    if (workspaceProgress(t, meta, reference, mode, settings) < 100 ||
        !finishedStage(boardStage(t, meta, reference, mode, settings))) result.add(t.id)
  }
  return result
}
