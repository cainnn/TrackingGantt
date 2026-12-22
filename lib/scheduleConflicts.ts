import type { Task, Dependency } from '../types'
import { getPlanScheduleIssues, type ScheduleIssue } from './planScheduleValidation'
import { scheduleMinute } from './scheduleAnalysis'
import { retainedSchedule } from './statusCalibration'

export interface ScheduleConflict extends ScheduleIssue {
  cause: string
  suggestion: string
  differenceMinutes: number | null
}

/** Calibration may leave an overlap on an untouched successor. A violation
 * on a task being edited, or a change to a hard constraint, still blocks. */
export function retainedSuccessorConflict(issue: ScheduleIssue, changed: ReadonlySet<string>) {
  return issue.kind === 'dependency' && !!issue.relatedTaskId &&
    changed.has(issue.relatedTaskId) && !changed.has(issue.taskId)
}
type Plan = { tasks: Task[]; dependencies: Dependency[]; projectSettings?: import('./projectSettings').ProjectSettings | null }
const constraintNames: Record<string, string> = {
  muststarton: '必须于指定日期开始', mustfinishon: '必须于指定日期完成',
  startnoearlierthan: '不得早于指定日期开始', finishnoearlierthan: '不得早于指定日期完成',
  startnolaterthan: '不得晚于指定日期开始', finishnolaterthan: '不得晚于指定日期完成',
}
// Ignore names, progress and other edits that cannot change schedule feasibility.
function scheduleKey(plan: Plan): string {
  return JSON.stringify([
    plan.projectSettings?.autoSchedule ?? true,
    plan.tasks.filter(t => !t.is_deleted).map(t => [t.id, t.parent_id, t.start_date, t.end_date, t.auto_schedule !== false,
      !!t.inactive, t.constraint_type, t.constraint_date, t.deadline]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    plan.dependencies.map(d => [d.id, d.from_task_id, d.to_task_id, d.type, d.lag, d.active !== false]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ])
}
function inspect(plan: Plan) {
  const tasks = new Map(plan.tasks.map(t => [t.id, t]))
  const deps = new Map(plan.dependencies.map(d => [d.id, d]))
  return getPlanScheduleIssues(plan.tasks, plan.dependencies, { settings: plan.projectSettings, includeManualConflicts: true, includeAlignment: false }).map(issue => {
    const task = tasks.get(issue.taskId), dep = issue.dependencyId ? deps.get(issue.dependencyId) : undefined
    const from = dep ? tasks.get(dep.from_task_id) : undefined
    const start = scheduleMinute(task?.start_date), end = scheduleMinute(task?.end_date)
    const constraint = scheduleMinute(task?.constraint_date)
    let differenceMinutes: number | null = null
    let rule: unknown = issue.kind
    let cause = issue.message, suggestion = '请检查任务日期及前置关系。'
    if (issue.kind === 'dependency' && dep && task && from) {
      const source = scheduleMinute(dep.type & 2 ? from.end_date : from.start_date)
      const actual = dep.type & 1 ? end : start
      if (source != null && actual != null) differenceMinutes = source + (dep.lag ?? 0) - actual
      rule = [dep.from_task_id, dep.to_task_id, dep.type, dep.lag ?? 0]
      cause = task.auto_schedule === false ? '后续任务为手动排程，前置变化不会自动移动它。'
        : task.constraint_date && constraintNames[task.constraint_type ?? '']
          ? `后续任务设置了“${constraintNames[task.constraint_type!]}”（${task.constraint_date.replace('T', ' ')}），与前置要求无法同时满足。`
          : '后续任务的日期早于前置关系及间隔所要求的日期。'
      suggestion = task.auto_schedule === false ? '调整手动任务日期，或改为自动排程；也可核对前置关系和间隔。'
        : '调整前置任务的日期或工期，放宽后续任务的日期限制，或核对依赖类型和间隔。'
      if (retainedSchedule(dep, from, task)) {
        cause = '本次校准只调整到期任务和上级汇总，后续任务保留原起止日期和工期。'
        suggestion = '请核对依赖和间隔。确认保留原排期后可以保存。'
      }
    } else if (issue.kind === 'constraint' && task) {
      const actual = task.constraint_type?.startsWith('finish') || task.constraint_type === 'mustfinishon' ? end : start
      if (actual != null && constraint != null) differenceMinutes = Math.abs(actual - constraint)
      rule = [task.constraint_type, task.constraint_date]
      cause = `任务设置了“${constraintNames[task.constraint_type ?? ''] ?? task.constraint_type}”，本次排程超出该限制。${task.auto_schedule === false ? '手动任务不会自动对齐限制日期。' : ''}`
      suggestion = '核对限制日期是否仍有效，或调整任务日期、工期及前置关系。'
    } else if (issue.kind === 'deadline' && task) {
      const deadline = scheduleMinute(task.deadline)
      if (end != null && deadline != null) differenceMinutes = end - deadline
      rule = task.deadline
      cause = '本次排程使任务完成日期超过截止日期。'
      suggestion = '核对截止日期，或调整前置任务和工期以提前完成；此项仅提醒。'
    } else if (issue.kind === 'dates') {
      if (start != null && end != null) differenceMinutes = start - end
      suggestion = '修正开始、完成日期或工期，保证完成日期不早于开始日期。'
    } else if (issue.kind === 'cycle') {
      suggestion = '检查前置任务链，删除使任务直接或间接依赖自身的关系。'
    } else if (issue.kind === 'missing') {
      suggestion = '移除无效依赖，或恢复关系中缺失的任务。'
    }
    return { conflict: { ...issue, cause, suggestion, differenceMinutes } as ScheduleConflict, rule: JSON.stringify(rule) }
  })
}

/** Compare the complete gesture after cascading, not its intermediate updates. */
export function getNewScheduleConflicts(before: Plan, after: Plan): ScheduleConflict[] {
  if (scheduleKey(before) === scheduleKey(after)) return []
  const previous = new Map(inspect(before).map(item => [item.conflict.id, item]))
  return inspect(after).filter(item => {
    const old = previous.get(item.conflict.id)
    if (!old || old.rule !== item.rule || old.conflict.severity !== item.conflict.severity) return true
    return item.conflict.differenceMinutes != null && old.conflict.differenceMinutes != null
      && item.conflict.differenceMinutes > old.conflict.differenceMinutes
  }).map(item => item.conflict)
}
