import type { Task } from '../types'
import type { SaveBaseline } from './clientSave'
import { toDateTimeStr } from './clientTime'
import { invalidScheduleField } from './projectPrecision'
import { projectSettings, type ProjectSettings } from './projectSettings'
import { computeTaskProgress, dueAt, progressDate, progressWindow } from './projectProgress'
import { activeScheduleTasks, scheduleMinute } from './scheduleAnalysis'
import { getNewScheduleConflicts, retainedSuccessorConflict } from './scheduleConflicts'
import { waitingForPredecessors } from './statusScheduling'
import { civilSpan, durationValue, parseWorkDuration, spanForWork } from './workCalendar'

export type DurationReview = {
  start: string; end: string; value: string; percent: number; waiting: boolean; pastDeadline: boolean
  confirmation: string; successorConflicts?: number
}
export class DurationError extends Error {}

// The duration shown to a member is the same working duration used in the Gantt grid.
// The stored span still counts elapsed minutes, including breaks and weekends.
export function durationBasis(t: Task, settings: ProjectSettings | null | undefined, hourly: boolean, status: string | null) {
  const config = projectSettings(settings, hourly)
  return JSON.stringify([t.name, toDateTimeStr(t.start_date), toDateTimeStr(t.end_date), t.duration,
    hourly, config.durationStep, durationValue(t, config), progressDate(status, hourly)])
}

export function reviewAssignedDuration(plan: SaveBaseline, taskId: string, hourly: boolean, input: unknown) {
  if (plan.progressMode !== 'auto') throw new DurationError('仅在状态日期模式下可按实际工期校正计划。')
  const {tasks, dependencies} = plan
  const task = activeScheduleTasks(tasks).find(t => t.id === taskId)
  if (!task || task.is_milestone || tasks.some(t => !t.is_deleted && t.parent_id === taskId))
    throw new DurationError('仅可调整启用中的非里程碑子任务或独立任务。')
  if (!task.start_date || !task.end_date) throw new DurationError('请先由项目编辑者补全起止日期。')
  const settings = projectSettings(plan.projectSettings, hourly)
  const work = typeof input === 'string' && /^\d{1,10}(?:\.\d{1,6})?$/.test(input)
    ? parseWorkDuration(input, settings, hourly) : null
  if (work == null) throw new DurationError('请填写大于零、可换算为完整' + (hourly ? '小时' : '工作日') + '的工期。')
  // Keep a constrained finish fixed, including active FF / SF links.
  const reverse = task.constraint_type === 'mustfinishon' && !!task.constraint_date ||
    settings.autoSchedule && task.auto_schedule !== false && dependencies.some(d =>
      d.to_task_id === taskId && d.active !== false && (d.type === 1 || d.type === 3))
  const edge = reverse ? task.end_date : task.start_date
  const anchor = scheduleMinute(edge)
  const range = spanForWork(edge, work, settings.calendar, hourly || (anchor != null && anchor % 1440 !== 0), reverse)
  if (anchor == null || !range) throw new DurationError('工期超出可排范围或日期不符合项目精度。')
  // A resting day at the fixed boundary must not silently move that boundary.
  const span = reverse ? civilSpan(scheduleMinute(range.start_date)!, anchor) : civilSpan(anchor, scheduleMinute(range.end_date)!)
  if (!span || span.duration > 2147483647 || span.duration <= 0) throw new DurationError('工期超出可排范围。')
  if (span.start_date === toDateTimeStr(task.start_date) && span.end_date === toDateTimeStr(task.end_date) && span.duration === task.duration)
    throw new DurationError('工期已经一致，无需更新。')
  const error = invalidScheduleField(span, {...task})
  if (error) throw new DurationError(error)
  const target = {...task, ...span}
  // Recompute only this chain of summary dates. A leaf change cannot grant
  // permission to reschedule a colleague's task, even through a dependency.
  const byId = new Map(tasks.filter(t => !t.is_deleted).map(t => [t.id,t]))
  const children = new Map<string,string[]>()
  for (const t of byId.values()) if (t.parent_id) {
    if (!children.has(t.parent_id)) children.set(t.parent_id, [])
    children.get(t.parent_id)!.push(t.id)
  }
  const updates = [target], seen = new Set([taskId])
  byId.set(taskId, target)
  for (let id = task.parent_id; id; id = byId.get(id)?.parent_id ?? null) {
    const parent = byId.get(id)
    if (seen.has(id) || !parent) throw new DurationError('任务层级异常，请联系项目编辑者。')
    seen.add(id)
    let start = Infinity, end = -Infinity
    for (const childId of children.get(id) ?? []) {
      const child = byId.get(childId)!
      start = Math.min(start, scheduleMinute(child.start_date) ?? Infinity)
      end = Math.max(end, scheduleMinute(child.end_date) ?? -Infinity)
    }
    const rollup = civilSpan(start,end)
    if (!rollup || rollup.duration > 2147483647) throw new DurationError('摘要日期超出可排范围。')
    if (toDateTimeStr(parent.start_date) === rollup.start_date && toDateTimeStr(parent.end_date) === rollup.end_date && parent.duration === rollup.duration) continue
    const summary = {...parent, ...rollup}
    updates.push(summary)
    byId.set(id, summary)
  }
  const next = tasks.map(t => byId.get(t.id) ?? t)
  const status = progressDate(plan.statusDate, hourly)
  const calibrating = dueAt(task.end_date, progressWindow(status))
  const changed = new Set(updates.map(t => t.id))
  let successorConflicts = 0
  for (const issue of getNewScheduleConflicts(plan, {...plan, tasks:next})) {
    if (issue.kind === 'deadline') continue
    if (calibrating && retainedSuccessorConflict(issue, changed)) successorConflicts++
    else throw new DurationError('该工期会与依赖关系或日期限制冲突。请联系项目编辑者核对关联排期。')
  }
  const waiting = waitingForPredecessors(next, dependencies, status, hourly).has(taskId)
  const review: Omit<DurationReview,'confirmation'> = {
    start:span.start_date, end:span.end_date, value:durationValue(target, settings),
    percent:waiting ? 0 : computeTaskProgress(target,status,'auto',settings),
    waiting, pastDeadline:!!target.deadline && span.end_date > toDateTimeStr(target.deadline)!,
    ...(successorConflicts && {successorConflicts}),
  }
  return { review, updates }
}
