import type { Task, ProgressMode } from '@/types'
import { toDateTimeStr } from './clientTime'
import { scheduleMinute } from './scheduleAnalysis'

export function validReportedPercent(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

/** 保留原始精度，汇总后再取整。 */
function progressRatio(task: Task, sd: number | null, mode: ProgressMode): number {
  if (mode === 'manual') return (task.percent_done ?? 0) / 100
  if (sd == null || !task.start_date || !task.end_date) return (task.percent_done ?? 0) / 100
  // Match PostgreSQL TIMESTAMP arithmetic even when the browser observes DST.
  const start = scheduleMinute(task.start_date)
  const end = scheduleMinute(task.end_date)
  if (start == null || end == null) return (task.percent_done ?? 0) / 100
  if (sd >= end)   return 1
  if (sd <= start) return 0
  return (sd - start) / (end - start)
}

/** 按项目模式计算叶子任务完成百分比 (0-100 整数) */
export function computeTaskProgress(task: Task, statusDate?: string | Date | null, mode: ProgressMode = 'auto'): number {
  const sd = scheduleMinute(toDateTimeStr(statusDate))
  const ratio = progressRatio(task, sd, mode)
  // A small positive remainder in a long project must not close a task.
  return mode === 'auto' && ratio < 1 ? Math.min(99, Math.round(ratio * 100)) : Math.round(ratio * 100)
}

/** 摘要任务进度：所有后代叶子任务按工期加权的完成度。 */
export function computeSummaryProgressMap(tasks: Task[], statusDate?: string | null, mode: ProgressMode = 'auto'): Map<string, number> {
  const result = new Map<string, number>()
  const sd = scheduleMinute(toDateTimeStr(statusDate))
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
      const work = leaf.duration ?? (mode === 'manual' ? 0 : 1)
      totalWork += work
      completedWork += work * progressRatio(leaf, sd, mode)
    }

    result.set(summaryId, totalWork > 0 ? Math.round((completedWork / totalWork) * 100) : 0)
  }

  return result
}

/** SUM(工期×完成比例) / SUM(工期)，仅统计叶子任务，与后端 SQL 保持一致 */
export function computeProjectProgressPercent(tasks: Task[], statusDate?: string | null, mode: ProgressMode = 'auto'): number {
  if (tasks.length === 0) return 0
  const sd = scheduleMinute(toDateTimeStr(statusDate))
  const parentIds = new Set<string>()
  for (const t of tasks) { if (!t.is_deleted && t.parent_id) parentIds.add(t.parent_id) }
  let totalWork = 0
  let completedWork = 0
  for (const t of tasks) {
    if (t.is_deleted || parentIds.has(t.id)) continue
    if (t.duration == null || (mode === 'auto' && (!t.start_date || !t.end_date))) continue
    totalWork += t.duration
    completedWork += t.duration * progressRatio(t, sd, mode)
  }
  return totalWork > 0 ? Math.round((completedWork / totalWork) * 100) : 0
}
