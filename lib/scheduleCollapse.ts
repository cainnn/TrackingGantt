import type { Task, Dependency } from '../types'
import { addMinutesStr, toDateTimeStr } from './clientTime'
import { moveToWork, type ScheduleOptions } from './effort'
import { scheduleDurationMinutes } from './clientTaskEdit'
import { runFullCascade, snapTaskUpdatesToDayLevel } from './clientScheduling'
import { getNowYmdHm, getTodayYmd } from './statusDatePolicy'

/** Recalculate a changed link and its downstream chain, or align the selected plan. */
export function planScheduleCollapse(
  tasks: Task[], dependencies: Dependency[],
  reason: { removedDependencies: Dependency[] } | { changedDependency: Dependency } | { alignUnlinked: true } | { repairDependencies: true },
  options: ScheduleOptions & { anchorDate?: string } = {},
) {
  const byId = new Map(tasks.filter(t => !t.is_deleted).map(t => [t.id, t]))
  const summaries = new Set([...byId.values()].map(t => t.parent_id).filter(Boolean))
  const ancestors = (id: string) => {
    const result = new Set<string>()
    let parent = byId.get(id)?.parent_id
    while (parent && !result.has(parent)) {
      result.add(parent)
      parent = byId.get(parent)?.parent_id
    }
    return result
  }
  const ancestry = new Map([...byId.keys()].map(id => [id, ancestors(id)]))
  const inactive = (id: string) => !byId.has(id) || byId.get(id)?.inactive
    || [...(ancestry.get(id) ?? [])].some(parent => byId.get(parent)?.inactive)
  const effective = (d: Dependency) => d.active !== false && !inactive(d.from_task_id) && !inactive(d.to_task_id)
    && !ancestry.get(d.from_task_id)?.has(d.to_task_id) && !ancestry.get(d.to_task_id)?.has(d.from_task_id)
  const activeDeps = dependencies.filter(effective)
  const hasIncoming = new Set(activeDeps.map(d => d.to_task_id))
  // Cycles and their downstream tasks require relationship edits, not date repair.
  const degree = new Map([...byId.keys()].map(id => [id, 0]))
  const successors = new Map<string, string[]>()
  for (const d of activeDeps) {
    degree.set(d.to_task_id, degree.get(d.to_task_id)! + 1)
    successors.set(d.from_task_id, [...(successors.get(d.from_task_id) ?? []), d.to_task_id])
  }
  const ready = [...degree].filter(([, count]) => count === 0).map(([id]) => id)
  for (let index = 0; index < ready.length; index++) for (const id of successors.get(ready[index]) ?? []) {
    degree.set(id, degree.get(id)! - 1)
    if (!degree.get(id)) ready.push(id)
  }
  const blocked = new Set([...degree].filter(([, count]) => count > 0).map(([id]) => id))
  const anchor = toDateTimeStr(options.anchorDate ?? (options.isMinute ? `${getNowYmdHm().slice(0, 13)}:00:00` : `${getTodayYmd()}T00:00:00`))
  if (!anchor) throw new Error('无效的排程对齐日期')
  if (options.settings?.autoSchedule === false) return { tasks, updatedTasks: [] as Task[], anchor, directTaskIds: [] as string[] }
  const repairDependencies = 'repairDependencies' in reason
  const startingTasks = new Set('changedDependency' in reason
    ? [reason.changedDependency].filter(effective).map(d => d.to_task_id)
    : 'removedDependencies' in reason
    ? reason.removedDependencies.filter(effective).map(d => d.to_task_id)
    : [...byId.values()].filter(t => hasIncoming.has(t.id) === repairDependencies && !summaries.has(t.id) && !inactive(t.id) && t.auto_schedule !== false
      && (!t.constraint_type || ['asap', 'none'].includes(t.constraint_type))
      && (repairDependencies || toDateTimeStr(t.start_date)! > anchor) && scheduleDurationMinutes(t.start_date, t.end_date, !!options.isMinute) != null
      && scheduleDurationMinutes(t.start_date, t.end_date, !!options.isMinute)! >= 0).map(t => t.id))
  const affected = new Set<string>()
  const rollupParents = new Set<string>()
  const queue = [...startingTasks]
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]
    const task = byId.get(id)
    // Manual tasks block dependency propagation. A parent reached through a
    // changed child still derives its dates from the group, even in manual mode.
    if (!task || affected.has(id) || inactive(id) || blocked.has(id)
      || (task.auto_schedule === false && !rollupParents.has(id))) continue
    affected.add(id)
    if (task.parent_id) {
      rollupParents.add(task.parent_id)
      queue.push(task.parent_id)
    }
    queue.push(...(successors.get(id) ?? []))
  }
  let finalTasks = tasks.map(task => {
    if (!affected.has(task.id) || !startingTasks.has(task.id) || hasIncoming.has(task.id) || summaries.has(task.id)
      || !task.start_date || !task.end_date || toDateTimeStr(task.start_date)! <= anchor) return task
    // Unlinked future work can start at the anchor; never postpone an existing start.
    const span = moveToWork(task, anchor, options)
    if (span) return { ...task, ...span }
    if (options.settings) return task
    const duration = task.is_milestone ? 0 : Math.max(0, scheduleDurationMinutes(task.start_date, task.end_date, !!options.isMinute) ?? 0)
    return { ...task, start_date: anchor, end_date: addMinutesStr(anchor, duration), duration }
  })
  // Summary rollups happen after dependencies. Feed their new dates back into successors,
  // including chains spanning several summaries, until the affected schedule stabilizes.
  for (let pass = 0; pass < affected.size; pass++) {
    const cascade = runFullCascade(finalTasks.map(t => affected.has(t.id) ? t : { ...t, auto_schedule: false }), dependencies, options)
      .filter(t => affected.has(t.id))
    const updates = new Map((options.isMinute ? cascade : snapTaskUpdatesToDayLevel(cascade, finalTasks, dependencies)).map(t => [t.id, t]))
    if (!updates.size) break
    finalTasks = finalTasks.map(t => updates.get(t.id) ?? t)
  }
  const fields = ['start_date', 'end_date', 'duration', 'original_start_date', 'original_end_date'] as const
  finalTasks = finalTasks.map((task, index) => fields.every(field => (task[field] ?? null) === (tasks[index][field] ?? null)) ? tasks[index] : task)
  const updatedTasks = finalTasks.filter((t, index) => t !== tasks[index])
  return { tasks: finalTasks, updatedTasks, anchor,
    directTaskIds: updatedTasks.filter(t => startingTasks.has(t.id) && hasIncoming.has(t.id) === repairDependencies && !summaries.has(t.id)).map(t => t.id) }
}
