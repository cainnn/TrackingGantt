import type { ProgressMode, Task } from '../types'
import type { SaveBaseline } from './clientSave'
import { toDateTimeStr } from './clientTime'
import { isUuid } from './projectAccessPolicy'
import { invalidScheduleField } from './projectPrecision'
import { computeProjectProgressPercent, ganttProgressOverrides, computeTaskProgress, dueAt, progressDate, progressWindow, validReportedPercent } from './projectProgress'
import { reportedStage, type BoardStage, type WorkspaceData } from './projectWorkspace'
import { activeScheduleTasks } from './scheduleAnalysis'
import { StatusInputError, forecastFinish, scheduleStatusTasks, statusCutoff, waitingForPredecessors, type StatusDriver } from './statusScheduling'
import { getNewScheduleConflicts, retainedSuccessorConflict } from './scheduleConflicts'
import { datesChanged } from './statusCalibration'

export { StatusInputError, forecastFinish, statusCutoff, statusDateLabel } from './statusScheduling'

export type StatusPlan = SaveBaseline & { revision: string }
export type StatusStages = Record<string, BoardStage>
export interface StatusSource {
  plan: StatusPlan
  workspace?: Pick<WorkspaceData, 'taskMeta' | 'resources'>
  stages: StatusStages
  manualStages?: StatusStages
  assignees?: Record<string, string[]>
  hourly: boolean
  latestId: string | null
  workspaceRevision: number
}
export function stagesForMode(source: StatusSource, mode: ProgressMode) {
  return mode === 'manual' ? source.manualStages ?? source.stages : source.stages
}

export interface StatusCheck {
  taskId: string
  completed: boolean
  /** Whole calendar days or whole hours, depending on project precision. */
  remaining?: number
  /** Only for unfinished tasks in manual reporting mode. */
  percent?: number
  note?: string
}
export interface StatusRequest {
  id: string
  statusDate: string
  progressMode: ProgressMode
  latestId: string | null
  workspaceRevision: number
  checks: StatusCheck[]
  note: string
}
export interface StatusSummary {
  hourly: boolean
  mode: ProgressMode
  progress: number
  total: number
  completed: number
  due: number
  unfinished: number
  shifted: number
  deferred?: number
  baselineName: string | null
}
export interface StatusVersionInfo {
  id: string
  number: number
  statusDate: string
  author: string
  savedAt: string
  note: string
  summary: StatusSummary
}
export interface StatusRecord {
  taskId: string
  kind: 'summary' | 'inactive' | 'task' | 'milestone'
  beforeStart: string | null
  beforeEnd: string | null
  beforePercent: number
  previousStage?: BoardStage
  percent: number
  stage: BoardStage
  assignees: string[]
  check?: StatusCheck
  driver?: StatusDriver
  moved: boolean
}
export interface StatusSnapshot extends Pick<SaveBaseline, 'tasks' | 'dependencies' | 'planBaseline' | 'lines' | 'customFields' | 'planningStatus' | 'projectSettings'> {
  workspace?: Pick<WorkspaceData, 'taskMeta' | 'resources'>
  records: StatusRecord[]
}
export interface StatusVersionDetail extends StatusVersionInfo { snapshot: StatusSnapshot }
export interface StatusProposal {
  tasks: Task[]
  stages: StatusStages
  records: StatusRecord[]
  summary: StatusSummary
  warnings: string[]
}

export function canRecordStatus(user: { id: string; role: string; teamRole?: string },
  project: { user_id: string; project_access?: string; project_right?: string | null; is_project_manager?: boolean }) {
  return project.project_access === 'edit' && user.role !== 'view' &&
    (project.project_right === 'admin' || (!project.project_right && (project.is_project_manager === true || user.role === 'administrator' || user.teamRole === 'owner' || user.teamRole === 'manager' || project.user_id === user.id)))
}

export function dueStatusTasks(tasks: Task[], date: string, hourly: boolean) {
  const cutoff = progressWindow(progressDate(statusCutoff(date, hourly), hourly))
  const parents = new Set(tasks.filter(t => !t.is_deleted).map(t => t.parent_id))
  return activeScheduleTasks(tasks).filter(t => !parents.has(t.id) && dueAt(t.end_date, cutoff))
}

/** Only due tasks enter the review. Automatic reporting starts from the
 * selected cutoff even if a stale stage or a manual percentage says otherwise. */
export function suggestedCompletion(task: Task, _stage: BoardStage | undefined, mode: ProgressMode, date: string) {
  if (mode === 'auto') return dueAt(task.end_date, progressWindow(date))
  return task.percent_done === 100
}

function cleanNote(value: unknown, limit: number): string {
  if (value == null) return ''
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) {
    throw new StatusInputError('请检查说明的内容和长度')
  }
  return value.trim()
}

/** After a concurrent board edit, reuse only answers made on the very same
 * plan and review. A change of assignees or stage invalidates that row. */
export function reusableChecks(previous: StatusSource, request: StatusRequest, next: StatusSource, mode: ProgressMode) {
  if (previous.plan.revision !== next.plan.revision || previous.latestId !== next.latestId ||
      previous.hourly !== next.hourly || request.progressMode !== mode) return []
  return request.checks.filter(({ taskId }) =>
    previous.stages[taskId] === next.stages[taskId] &&
    stagesForMode(previous, mode)[taskId] === stagesForMode(next, mode)[taskId] &&
    JSON.stringify(previous.assignees?.[taskId]) === JSON.stringify(next.assignees?.[taskId]))
}

export function validateStatusRequest(input: unknown, hourly: boolean): StatusRequest {
  const data = input as StatusRequest
  if (!data || !isUuid(data.id) || (data.latestId !== null && !isUuid(data.latestId))
    || !Number.isSafeInteger(data.workspaceRevision) || data.workspaceRevision < 0
    || !['manual', 'auto'].includes(data.progressMode) || !Array.isArray(data.checks)) throw new StatusInputError('状态日期版本参数无效')
  const statusDate = statusCutoff(data.statusDate, hourly)
  const checks = data.checks.map(check => {
    if (!check || !isUuid(check.taskId) || typeof check.completed !== 'boolean') {
      throw new StatusInputError('请核对任务完成状态和说明')
    }
    const note = cleanNote(check.note, 500)
    if (!check.completed) {
      forecastFinish(statusDate, check.remaining!, hourly)
      if (data.progressMode === 'auto' && check.percent != null) throw new StatusInputError('自动模式无需填报比例')
      if (data.progressMode === 'manual' && (!validReportedPercent(check.percent) || check.percent === 100)) {
        throw new StatusInputError('未完成任务的手工完成比例应为 0 到 99 的整数')
      }
    } else if (check.remaining != null || check.percent != null) {
      throw new StatusInputError('已完成任务无需填报剩余工期或进度')
    }
    return { taskId: check.taskId, completed: check.completed,
      ...(!check.completed && { remaining: check.remaining, ...(data.progressMode === 'manual' && { percent: check.percent }) }),
      ...(note && { note }) }
  })
  return { id: data.id, latestId: data.latestId, workspaceRevision: data.workspaceRevision,
    progressMode: data.progressMode, statusDate, checks, note: cleanNote(data.note, 1000) }
}

export function buildStatusProposal(source: StatusSource, request: StatusRequest): StatusProposal {
  const { plan, hourly } = source
  const { progressMode: mode, statusDate: date } = request
  const due = dueStatusTasks(plan.tasks, date, hourly)
  const checks = new Map(request.checks.map(check => [check.taskId, check]))
  const dueIds = new Set(due.map(task => task.id))
  const invalidCoverage = () => new StatusInputError('到期任务清单有遗漏、重复或范围外的任务，请刷新后重新预览')
  if (checks.size !== request.checks.length || request.checks.some(c => !dueIds.has(c.taskId))) throw invalidCoverage()
  const stages = { ...stagesForMode(source, mode) }
  const { tasks, drivers, active, parents } = scheduleStatusTasks({ ...source, stages }, date, mode, checks)
  if (!tasks.length) throw new StatusInputError('项目还没有任务')
  // Only the server-derived dependency chain may exempt a row from confirmation.
  if (due.some(t => !checks.has(t.id) && !drivers.get(t.id)?.deferred)) throw invalidCoverage()
  const initial = new Map(plan.tasks.map(t => [t.id, t]))
  const unfinished = due.length - request.checks.filter(c => c.completed).length
  const deferred = due.filter(t => drivers.get(t.id)?.deferred).length
  const dependencies = plan.dependencies
  const changed = new Set(tasks.filter(task => datesChanged(initial.get(task.id)!, task)).map(task => task.id))
  const conflicts = getNewScheduleConflicts(plan, { tasks, dependencies, projectSettings: plan.projectSettings })
  const blocking = conflicts.filter(c => !retainedSuccessorConflict(c, changed) &&
    (c.severity === 'error' || (c.kind === 'constraint' && changed.has(c.taskId))))
  if (blocking.length) throw new StatusInputError(blocking.slice(0, 4).map(c => c.message).join('。') + '。请调整任务填报或先处理排程冲突。')
  const warnings = conflicts.map(c => retainedSuccessorConflict(c, changed) ? c.message + '，已保留后续任务的原排期。' : c.message)
  const at = progressDate(date, hourly)
  const beforeWaiting = mode === 'auto' ? waitingForPredecessors(plan.tasks, dependencies, at, hourly).keys() : []
  const waiting = new Set(drivers.keys())
  const beforeSummaries = ganttProgressOverrides(plan.tasks, at, mode, plan.projectSettings, beforeWaiting)
  const summaries = ganttProgressOverrides(tasks, at, mode, plan.projectSettings, waiting)
  let completed = 0, total = 0, shifted = 0
  const records = tasks.map((task): StatusRecord => {
    const before = initial.get(task.id)!
    const check = checks.get(task.id)
    const driver = drivers.get(task.id)
    const kind = !active.has(task.id) ? 'inactive' : parents.has(task.id) ? 'summary' : task.is_milestone ? 'milestone' : 'task'
    const beforeStart = toDateTimeStr(before.start_date), beforeEnd = toDateTimeStr(before.end_date)
    const moved = changed.has(task.id)
    if (moved) {
      const problem = invalidScheduleField({ ...task }, { ...before })
      if (problem) throw new StatusInputError('「' + task.name + '」' + problem)
      if ((task.duration ?? 0) > 2147483647) throw new StatusInputError('「' + task.name + '」工期过长，请核实剩余时间')
    }
    const projected = summaries.get(task.id) ?? computeTaskProgress(task, at, mode, plan.projectSettings)
    const percent = check ? check.completed ? 100 : Math.min(99, projected) : projected
    if (check || mode === 'manual') stages[task.id] = reportedStage(percent, stages[task.id])
    if (mode === 'auto' && !check && (kind === 'task' || kind === 'milestone') && task.end_date) {
      const previous = source.stages[task.id]
      if (driver || previous === 'done' || previous === 'closed') stages[task.id] = projected ? 'in_progress' : 'open'
    }
    const stage: BoardStage = stages[task.id] ?? (percent >= 100 ? 'done' : percent ? 'in_progress' : 'open')
    if (kind === 'task' || kind === 'milestone') {
      total++
      if (stage === 'done' || stage === 'closed') completed++
      if (moved && !check) shifted++
    }
    return { taskId: task.id, kind, beforeStart, beforeEnd,
      ...(driver && source.stages[task.id] && source.stages[task.id] !== stage && { previousStage: source.stages[task.id] }),
      beforePercent: beforeSummaries.get(task.id) ?? computeTaskProgress(before, at, mode, plan.projectSettings),
      assignees: source.assignees?.[task.id] ?? (task.assignee ? [task.assignee] : []), percent, stage, check, moved, ...(driver && { driver }) }
  })
  return { tasks, records, stages, warnings, summary: {
    hourly, mode, progress: computeProjectProgressPercent(tasks, at, mode, plan.projectSettings, waiting), total, completed,
    due: due.length, unfinished, shifted, ...(deferred && { deferred }), baselineName: plan.planBaseline?.sourceVersionName ?? null,
  } }
}
