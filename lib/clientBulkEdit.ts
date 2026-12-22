import type { Task, Dependency } from '../types'
import { addMinutesStr, alignHour, diffMinutesStr } from './clientTime'
import { cascadeTaskEdits } from './clientScheduling'
import { moveToWork, type ScheduleOptions } from './effort'
import { hasPastStartDate } from './clientTaskEdit'

export function selectedTreeIds(tasks: Task[], selectedIds: string[]): Set<string> {
  const ids = new Set(selectedIds)
  let changed = true
  while (changed) {
    changed = false
    for (const t of tasks) if (!t.is_deleted && t.parent_id && ids.has(t.parent_id) && !ids.has(t.id)) {
      ids.add(t.id); changed = true
    }
  }
  return ids
}
export interface BulkEdit {
  assignee?: string | null
  autoSchedule?: boolean
  shiftMinutes?: number
}
export function buildBulkEdit(tasks: Task[], deps: Dependency[], ids: string[], edit: BulkEdit, isMinute: boolean, anchor: string, today: string | Date = new Date(), options: ScheduleOptions = {}): Task[] {
  const selected = selectedTreeIds(tasks, ids)
  const summaries = new Set(tasks.filter(t => !t.is_deleted).map(t => t.parent_id))
  const shift = edit.shiftMinutes ?? 0
  if (!Number.isFinite(shift) || !Number.isInteger(shift) || shift % (isMinute ? 60 : 1440)) throw new Error('请输入有效的整数工期')
  const updates = new Map<string, Task>()
  for (const t of tasks) {
    if (!selected.has(t.id) || t.is_deleted) continue
    const updated = { ...t }
    if ('assignee' in edit) updated.assignee = edit.assignee ?? null
    if (!summaries.has(t.id)) {
      if (edit.autoSchedule !== undefined) updated.auto_schedule = edit.autoSchedule
      if (shift && t.start_date && t.end_date) {
        updated.start_date = addMinutesStr(isMinute ? alignHour(t.start_date) : t.start_date, shift)
        updated.end_date = t.is_milestone ? updated.start_date : addMinutesStr(isMinute ? alignHour(t.end_date, 'end') : t.end_date, shift)
        updated.duration = diffMinutesStr(updated.start_date, updated.end_date)
        // Pin a manual move only when the current plan would immediately reschedule it.
        if (options.settings?.autoSchedule !== false) updated.auto_schedule = false
        const span = updated.start_date && moveToWork(t, updated.start_date, { ...options, isMinute })
        if (span && options.settings?.autoSchedule && t.auto_schedule !== false) Object.assign(updated, span)
      } else if (options.settings?.autoSchedule !== false && edit.autoSchedule && t.start_date && t.end_date
          && !hasPastStartDate(t.start_date, today)
          && !deps.some(d => d.to_task_id === t.id && d.active !== false)
          && (!t.constraint_type || ['asap', 'none'].includes(t.constraint_type))) {
        const parentStart = tasks.find(p => p.id === t.parent_id)?.start_date
        updated.start_date = parentStart && parentStart > anchor ? parentStart : anchor
        updated.end_date = addMinutesStr(updated.start_date, t.duration ?? 0)
        const span = moveToWork(t, updated.start_date, { ...options, isMinute })
        if (span) Object.assign(updated, span)
      }
    }
    if (JSON.stringify(updated) !== JSON.stringify(t)) updates.set(t.id, updated)
  }
  const next = tasks.map(t => updates.get(t.id) ?? t)
  for (const t of cascadeTaskEdits(tasks, next, deps, { ...options, isMinute })) updates.set(t.id, t)
  return [...updates.values()]
}
