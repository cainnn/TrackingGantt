import type { Task, Dependency } from '../types'
import { runFullCascade } from './clientScheduling'
import { cascadeDragSuccessors } from './clientDragScheduling'
import { activeScheduleTasks } from './scheduleAnalysis'
import { toDateTimeStr } from './clientTime'
import { subdayDependencyTasks } from './dependencyPrecision'
import { projectSettings, validateCalendar, type ProjectSettings } from './projectSettings'
import { allocationCalendar, capacityPerDay, estimateSpan, moveToWork, taskEfforts, type ScheduleOptions } from './effort'

const moved = (a: Task, b: Task) => toDateTimeStr(a.start_date) !== toDateTimeStr(b.start_date) ||
  toDateTimeStr(a.end_date) !== toDateTimeStr(b.end_date) || a.duration !== b.duration

/** Only explicit settings changes and resource edits produce a proposal.
 * Reading a project, toggling units or changing the progress weight never reschedules it. */
export function projectScheduleProposal(tasks: Task[], dependencies: Dependency[], options: ScheduleOptions,
  previous?: ProjectSettings | null, assignedIds?: Set<string>) {
  const { settings, workspace, isMinute } = options
  const before = projectSettings(previous, isMinute)
  const warnings: string[] = []
  const empty = { updates: [] as Task[], warnings, directTaskIds: [] as string[] }
  if (!settings) return empty
  const calendarChanged = JSON.stringify(validateCalendar(before.calendar)) !== JSON.stringify(validateCalendar(settings.calendar))
  const realign = !assignedIds && settings.autoSchedule && (calendarChanged || !before.autoSchedule)
  const estimate = settings.workloadMode === 'estimate' && !!workspace &&
    (assignedIds || realign || calendarChanged || before.workloadMode !== 'estimate' || before.resourceCalendar !== settings.resourceCalendar)
  if (!realign && !estimate) return empty
  const automatic = new Set(activeScheduleTasks(tasks).filter(t => t.auto_schedule !== false).map(t => t.id))
  const summaries = new Set(tasks.filter(t => !t.is_deleted).map(t => t.parent_id))
  const precise = isMinute ? null : subdayDependencyTasks(tasks, dependencies)
  const updates: Record<string, Task> = {}
  const unavailable = new Set<string>()
  for (const t of tasks) {
    if (!automatic.has(t.id) || summaries.has(t.id) || !t.start_date || !t.end_date || (assignedIds && !assignedIds.has(t.id))) continue
    const entry = workspace?.taskMeta[t.id]
    const people = estimate ? [...taskEfforts(t, entry, workspace!.resources, options.members), ...(entry?.labor ?? [])].filter(a => a.hours && a.hours > 0) : []
    if (!realign && (!people.length || t.is_milestone)) continue
    if (!t.is_milestone && people.some(p => !capacityPerDay(settings, p) || !allocationCalendar(settings, p).weekdays.length)) {
      warnings.push('「' + t.name + '」缺少可用工作日或每日容量，保留原日期。')
      unavailable.add(t.id)
      continue
    }
    const rules = precise?.has(t.id) ? { ...options, isMinute: true } : options
    const reverse = t.constraint_type === 'mustfinishon' && !!t.constraint_date
    const anchor = reverse ? t.constraint_date! : t.start_date
    const next = realign ? moveToWork(t, anchor, rules, reverse, before.calendar) : estimateSpan(t, anchor, rules, reverse)
    if (!next || next.duration > 2147483647 ||
        (t.constraint_date && (reverse && next.end_date !== toDateTimeStr(t.constraint_date) ||
          t.constraint_type === 'muststarton' && next.start_date !== toDateTimeStr(t.constraint_date)))) {
      warnings.push('「' + t.name + '」超出可排范围或与指定日期冲突，保留原日期。')
      unavailable.add(t.id)
      continue
    }
    const changed = { ...t, ...next }
    if (moved(t, changed)) updates[t.id] = changed
  }
  const directTaskIds = Object.keys(updates)
  const seeded = tasks.map(t => unavailable.has(t.id) ? { ...t, auto_schedule: false } : t)
  if (realign) {
    // All existing dependencies become effective on enabling automatic scheduling.
    // Summary successors can require another pass after their children move.
    for (let pass = 0; pass <= summaries.size; pass++) {
      const changes = runFullCascade(seeded.map(t => updates[t.id] ?? t), dependencies, options)
      if (!changes.length) break
      for (const change of changes) updates[change.id] = change
    }
  } else if (directTaskIds.length) {
    Object.assign(updates, cascadeDragSuccessors(seeded, dependencies, updates, [], options))
  }
  return { updates: tasks.flatMap(t => updates[t.id] && moved(t, updates[t.id]) ? [updates[t.id]] : []), directTaskIds, warnings }
}
