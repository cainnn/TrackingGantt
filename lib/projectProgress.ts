import type { Project, Task, ProgressMode } from '@/types'
import { isHourlyProject } from './projectPrecision'
import { MIN_PER_DAY, toDateTimeStr } from './clientTime'
import type { ProjectSettings } from './projectSettings'
import { isFullWeek, taskWorkMinutes, workingMinutes } from './workCalendar'
import { scheduleMinute } from './scheduleAnalysis'

export function validReportedPercent(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

/** A date-only value includes the entire selected day for completion. An
 * hourly project keeps the time, including a cutoff of exactly midnight. */
export function progressDate(value: string | Date | null | undefined, hourly: boolean): string | null {
  const date = toDateTimeStr(value)
  return date ? hourly ? date : date.slice(0, 10) : null
}

/** A retained cutoff is not the basis of an ordinary project's reports. */
export function progressBasis(project: Pick<Project, 'progress_mode' | 'status_date' | 'time_granularity'>): string {
  if (project.progress_mode === 'manual') return '普通模式 · 实际填报'
  const hourly = isHourlyProject(project.time_granularity)
  const date = progressDate(project.status_date, hourly)
  return (hourly ? '状态时间 ' : '状态日期 ') + (date ? date.slice(0,16).replace('T', ' ') : '未设置')
}

export function progressWindow(value: string | Date | null | undefined) {
  const at = scheduleMinute(toDateTimeStr(value))
  if (at == null) return null
  const through = typeof value === 'string' && value.length === 10 ? at + MIN_PER_DAY - 1 : at
  return { at, through }
}

export function dueAt(end: string | null | undefined, window: ReturnType<typeof progressWindow>) {
  const finish = scheduleMinute(end)
  return finish != null && window != null && finish <= window.through
}

/** Keep the existing time anchor for work spanning the status date. */
export type ProjectProgressTask = Pick<Task,'id'|'parent_id'|'start_date'|'end_date'|'duration'|'percent_done'|'is_milestone'> &
  Partial<Pick<Task,'is_deleted'>>

function progressRatio(task: ProjectProgressTask, sd: ReturnType<typeof progressWindow>, mode: ProgressMode, settings?: ProjectSettings | null): number {
  if (mode === 'manual' || !sd || !task.end_date) return (task.percent_done ?? 0) / 100
  // Match PostgreSQL TIMESTAMP arithmetic even when the browser observes DST.
  const end = scheduleMinute(task.end_date)
  if (end == null) return (task.percent_done ?? 0) / 100
  if (sd.through >= end) return 1
  const start = scheduleMinute(task.start_date)
  if (start == null || sd.at <= start) return 0
  if (settings && !isFullWeek(settings.calendar)) {
    const work = workingMinutes(settings.calendar, start, end)
    // Keep the existing cutoff for manually dated work outside every shift.
    if (work) {
      const elapsed = workingMinutes(settings.calendar, start, sd.at)
      // Before the actual finish, even an off-hours tail must not close a task.
      return Math.min(elapsed / work, 1 - Number.EPSILON)
    }
  }
  return (sd.at - start) / (end - start)
}

/** 按项目模式计算叶子任务完成百分比 (0-100 整数) */
export function computeTaskProgress(task: Task, statusDate?: string | Date | null, mode: ProgressMode = 'auto', settings?: ProjectSettings | null): number {
  const sd = progressWindow(statusDate)
  const ratio = progressRatio(task, sd, mode, settings)
  // A small positive remainder in a long project must not close a task.
  return mode === 'auto' && ratio < 1 ? Math.min(99, Math.round(ratio * 100)) : Math.round(ratio * 100)
}

/** Weight leaf tasks exactly once even in nested or collapsed groups. */
function progressWeight(task: ProjectProgressTask, settings?: ProjectSettings | null, missing = 0) {
  if (settings?.progressWeight === 'count') return 1
  if (settings && !isFullWeek(settings.calendar)) return taskWorkMinutes(task, settings.calendar)
  return task.duration ?? missing
}
export function computeSummaryProgressMap(tasks: Task[], statusDate?: string | null, mode: ProgressMode = 'auto',
  settings?: ProjectSettings | null, waiting?: ReadonlySet<string>): Map<string, number> {
  const result = new Map<string, number>()
  const sd = progressWindow(statusDate)
  const activeTasks = tasks.filter(t => !t.is_deleted)
  const taskById = new Map(activeTasks.map(t => [t.id, t]))
  const childrenByParent = new Map<string, Task[]>()

  for (const task of activeTasks) {
    if (!task.parent_id || task.parent_id === task.id) continue
    if (!childrenByParent.has(task.parent_id)) childrenByParent.set(task.parent_id, [])
    childrenByParent.get(task.parent_id)!.push(task)
  }

  const summaryIds = [...childrenByParent.keys()].filter(id => taskById.has(id))
  const leafCache = new Map<string, Task[]>()

  function leafDescendants(parentId: string, visiting = new Set<string>()): Task[] {
    if (leafCache.has(parentId)) return leafCache.get(parentId)!
    if (visiting.has(parentId)) return []
    visiting.add(parentId)

    const leaves: Task[] = []
    for (const child of childrenByParent.get(parentId) ?? []) {
      if (childrenByParent.has(child.id)) {
        leaves.push(...leafDescendants(child.id, new Set(visiting)))
      } else {
        leaves.push(child)
      }
    }

    leafCache.set(parentId, leaves)
    return leaves
  }

  for (const summaryId of summaryIds) {
    const leaves = leafDescendants(summaryId)
    let totalWork = 0
    let completedWork = 0

    for (const leaf of leaves) {
      const work = progressWeight(leaf, settings, mode === 'manual' ? 0 : 1)
      totalWork += work
      if (mode === 'auto' && waiting?.has(leaf.id)) continue
      completedWork += work * progressRatio(leaf, sd, mode, settings)
    }

    result.set(summaryId, totalWork > 0 ? Math.round((completedWork / totalWork) * 100) : 0)
  }

  return result
}

/** A task waiting for a predecessor still contributes to its group's total
 * work, but an old finish date cannot mark it as completed. Applies only
 * to the live chart and its export, never a frozen status review. */
export function ganttProgressOverrides(tasks: Task[], at: string | null, mode: ProgressMode,
  settings: ProjectSettings | null | undefined, waitingIds: Iterable<string>) {
  const waiting = mode === 'auto' ? new Set(waitingIds) : undefined
  const progress = computeSummaryProgressMap(tasks, at, mode, settings, waiting)
  if (waiting) for (const id of waiting) progress.set(id, 0)
  return progress
}

export function waitingTaskIds(meta?:Record<string,{waitingFor?:string[]}>|null) {
  return new Set(Object.keys(meta??{}).filter(id=>meta?.[id]?.waitingFor?.length))
}

/** Project cards and summaries use the same selected weight. Keep blocked
 * tasks in the denominator even when the viewer cannot see their predecessors. */
export function computeProjectProgressPercent(tasks: ProjectProgressTask[], statusDate?: string | null, mode: ProgressMode = 'auto',
  settings?: ProjectSettings | null, waiting?: ReadonlySet<string>): number {
  if (tasks.length === 0) return 0
  const sd = progressWindow(statusDate)
  const parentIds = new Set<string>()
  for (const t of tasks) { if (!t.is_deleted && t.parent_id) parentIds.add(t.parent_id) }
  let totalWork = 0
  let completedWork = 0
  for (const t of tasks) {
    if (t.is_deleted || parentIds.has(t.id)) continue
    if (settings?.progressWeight !== 'count' && (t.duration == null || (mode === 'auto' && (!t.start_date || !t.end_date)))) continue
    const weight = progressWeight(t, settings)
    totalWork += weight
    if (mode==='auto' && waiting?.has(t.id)) continue
    completedWork += weight * progressRatio(t, sd, mode, settings)
  }
  return totalWork > 0 ? Math.round((completedWork / totalWork) * 100) : 0
}
