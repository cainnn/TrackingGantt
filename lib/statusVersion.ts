import type { Dependency, ProgressMode, Task } from '../types'
import type { SaveBaseline } from './clientSave'
import { MIN_PER_DAY, MIN_PER_HOUR, toDateTimeStr } from './clientTime'
import { isUuid } from './projectAccessPolicy'
import { invalidScheduleField } from './projectPrecision'
import { computeProjectProgressPercent, computeSummaryProgressMap, computeTaskProgress, validReportedPercent } from './projectProgress'
import type { BoardStage, WorkspaceData } from './projectWorkspace'
import { activeScheduleTasks, scheduleMinute } from './scheduleAnalysis'
import { getNewScheduleConflicts } from './scheduleConflicts'

export type StatusPlan = SaveBaseline & { revision: string }
export type StatusStages = Record<string, BoardStage>
export interface StatusSource {
  plan: StatusPlan
  stages: StatusStages
  assignees?: Record<string, string[]>
  hourly: boolean
  latestId: string | null
  workspaceRevision: number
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
  percent: number
  stage: BoardStage
  assignees: string[]
  check?: StatusCheck
  moved: boolean
}
export interface StatusSnapshot extends Pick<SaveBaseline, 'tasks' | 'dependencies' | 'planBaseline' | 'lines' | 'customFields' | 'planningStatus'> {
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
  project: { user_id: string; project_access?: string; is_project_manager?: boolean }) {
  return project.project_access === 'edit' && user.role !== 'view' &&
    (project.is_project_manager === true || user.role === 'administrator' || user.teamRole === 'owner' || user.teamRole === 'manager' || project.user_id === user.id)
}

export class StatusInputError extends Error {}

export function statusCutoff(value: unknown, hourly: boolean): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:[T ]([01]\d|2[0-3]):00(?::00)?)?$/.test(value)
    || scheduleMinute(value) == null || (!hourly && value.length > 10 && value.slice(11, 13) !== '00')) {
    throw new StatusInputError(hourly ? '请选择有效的状态日期和整点' : '请选择有效的状态日期')
  }
  return toDateTimeStr(value)!
}

export function statusDateLabel(value: string | null | undefined, hourly: boolean) {
  return value ? value.slice(0, hourly ? 16 : 10).replace('T', ' ') : '—'
}

export function dueStatusTasks(tasks: Task[], date: string, hourly: boolean) {
  const cutoff = statusCutoff(date, hourly).slice(0, hourly ? 16 : 10)
  const parents = new Set(tasks.filter(t => !t.is_deleted).map(t => t.parent_id))
  return activeScheduleTasks(tasks).filter(t => {
    const end = toDateTimeStr(t.end_date)
    return !parents.has(t.id) && !!end && end.slice(0, cutoff.length) <= cutoff
  })
}

/** The computed auto percentage describes the plan. Only an explicit workflow
 * stage or a reported percentage is evidence of actual completion. */
export function suggestedCompletion(task: Task, stage: BoardStage | undefined, mode: ProgressMode): boolean | undefined {
  if (stage === 'open' || stage === 'in_progress') return false
  if (mode === 'manual') return task.percent_done === 100
  if (stage === 'done' || stage === 'closed') return true
  return undefined
}

function stamp(minute: number) {
  const d = new Date(minute * 60000)
  if (!Number.isFinite(d.valueOf()) || d.getUTCFullYear() > 9999) throw new StatusInputError('预计完成日期超出允许范围')
  return d.toISOString().slice(0, 19)
}

export function forecastFinish(date: string, remaining: number, hourly: boolean) {
  if (!Number.isSafeInteger(remaining) || remaining <= 0) throw new StatusInputError('未完成任务必须填写大于零的整数剩余工期')
  return stamp(scheduleMinute(statusCutoff(date, hourly))! + remaining * (hourly ? MIN_PER_HOUR : MIN_PER_DAY))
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

/**
 * A status review may only push dates forward. A normal ASAP reschedule would
 * also pull unrelated tasks earlier. Walk children before summaries and sources
 * before automatic successors, honouring all four link endpoints and lags.
 */
function propagateEstimates(tasks: Task[], dependencies: Dependency[], source: StatusSource, request: StatusRequest,
  checks: Map<string, StatusCheck>, parents: Set<string>) {
  const original = new Map(source.plan.tasks.map(t => [t.id, t]))
  const byId = new Map(tasks.map(t => [t.id, t]))
  const active = new Set(activeScheduleTasks(tasks).map(t => t.id))
  const children = new Map<string, Task[]>()
  const edges = new Map<string, string[]>()
  const incoming = new Map<string, Dependency[]>()
  const degree = new Map(tasks.map(t => [t.id, 0]))
  const link = (from: string, to: string) => {
    if (!edges.has(from)) edges.set(from, [])
    edges.get(from)!.push(to)
    degree.set(to, degree.get(to)! + 1)
  }
  const moved = (task: Task) => {
    const previous = original.get(task.id)!
    return toDateTimeStr(task.start_date) !== toDateTimeStr(previous.start_date) ||
      toDateTimeStr(task.end_date) !== toDateTimeStr(previous.end_date)
  }
  for (const t of tasks) {
    if (!t.parent_id || !byId.has(t.parent_id)) continue
    if (!children.has(t.parent_id)) children.set(t.parent_id, [])
    children.get(t.parent_id)!.push(t)
    link(t.id, t.parent_id)
  }
  const ancestor = (parentId: string, child: Task) => {
    const seen = new Set<string>()
    let current: Task | undefined = child
    while (current?.parent_id && !seen.has(current.id)) {
      if (current.parent_id === parentId) return true
      seen.add(current.id)
      current = byId.get(current.parent_id)
    }
    return false
  }
  for (const d of dependencies) {
    if (d.active === false || !active.has(d.to_task_id) || !active.has(d.from_task_id) || parents.has(d.to_task_id)) continue
    const to = byId.get(d.to_task_id)!
    const completed = checks.get(to.id)?.completed ?? suggestedCompletion(to, source.stages[to.id], request.progressMode)
    if (to.auto_schedule === false || completed || ancestor(d.from_task_id, to)) continue
    if (!incoming.has(to.id)) incoming.set(to.id, [])
    incoming.get(to.id)!.push(d)
    link(d.from_task_id, to.id)
  }

  const ready = tasks.filter(t => degree.get(t.id) === 0)
  for (let i = 0; i < ready.length; i++) {
    const task = ready[i]
    const group = children.get(task.id)
    if (group?.some(moved)) {
      let start = Infinity, end = -Infinity
      for (const child of group) {
        start = Math.min(start, scheduleMinute(child.start_date) ?? Infinity)
        end = Math.max(end, scheduleMinute(child.end_date) ?? -Infinity)
      }
      if (end >= start) Object.assign(task, { start_date: stamp(start), end_date: stamp(end), duration: end - start })
    }
    const start = scheduleMinute(task.start_date), end = scheduleMinute(task.end_date)
    if (start != null && end != null) {
      let startAfter = start, finishAfter = end
      for (const d of incoming.get(task.id) ?? []) {
        const from = byId.get(d.from_task_id)!
        const before = original.get(d.from_task_id)!
        const type = d.type ?? 2
        const time = scheduleMinute(type & 2 ? from.end_date : from.start_date)
        const oldTime = scheduleMinute(type & 2 ? before.end_date : before.start_date)
        if (time == null || (oldTime != null && time <= oldTime)) continue
        const required = time + (d.lag ?? 0)
        if (type & 1) finishAfter = Math.max(finishAfter, required)
        else startAfter = Math.max(startAfter, required)
      }
      if (startAfter > start || finishAfter > end) {
        const remaining = checks.get(task.id)?.remaining
        if (remaining && !task.is_milestone) {
          // A delayed predecessor may put the start AFTER the cutoff.
          // Do not also carry the time already elapsed into that new window.
          finishAfter = Math.max(finishAfter, startAfter + remaining * (source.hourly ? MIN_PER_HOUR : MIN_PER_DAY))
          Object.assign(task, { start_date: stamp(startAfter), end_date: stamp(finishAfter), duration: finishAfter - startAfter })
        } else {
          const delta = Math.max(startAfter - start, finishAfter - end)
          Object.assign(task, { start_date: stamp(start + delta), end_date: stamp(end + delta) })
        }
      }
    }
    for (const id of edges.get(task.id) ?? []) {
      degree.set(id, degree.get(id)! - 1)
      if (!degree.get(id)) ready.push(byId.get(id)!)
    }
  }
  if (ready.length < tasks.length && tasks.some(t => degree.get(t.id) && (moved(t) ||
      (incoming.get(t.id) ?? []).some(d => moved(byId.get(d.from_task_id)!)) || children.get(t.id)?.some(moved)))) {
    throw new StatusInputError('延期涉及循环依赖，请先在甘特图中处理相关依赖')
  }
}

export function buildStatusProposal(source: StatusSource, request: StatusRequest): StatusProposal {
  const { plan, hourly } = source
  const { progressMode: mode, statusDate: date } = request
  const due = dueStatusTasks(plan.tasks, date, hourly)
  const checks = new Map(request.checks.map(check => [check.taskId, check]))
  if (checks.size !== request.checks.length || checks.size !== due.length || due.some(t => !checks.has(t.id))) {
    throw new StatusInputError('请逐项核对所有到期任务，不能遗漏、重复或加入范围外的任务')
  }
  const tasks = plan.tasks.filter(t => !t.is_deleted).map(t => ({ ...t }))
  if (!tasks.length) throw new StatusInputError('项目还没有任务')
  const parents = new Set(tasks.map(t => t.parent_id).filter((id): id is string => !!id))
  const initial = new Map(plan.tasks.map(t => [t.id, t]))
  const active = new Set(activeScheduleTasks(tasks).map(t => t.id))
  const unfinished = request.checks.filter(c => !c.completed)
  for (const task of tasks) {
    const check = checks.get(task.id)
    if (!check) continue
    if (mode === 'manual') task.percent_done = check.completed ? 100 : check.percent!
    if (check.completed) continue
    const end = forecastFinish(date, check.remaining!, hourly)
    const start = task.is_milestone ? end : toDateTimeStr(task.start_date) ?? date
    if (start > end) throw new StatusInputError('「' + task.name + '」开始晚于预计完成，请检查工期')
    Object.assign(task, { start_date: start, end_date: end, duration: scheduleMinute(end)! - scheduleMinute(start)! })
  }
  const dependencies = plan.dependencies
  if (unfinished.length) propagateEstimates(tasks, dependencies, source, request, checks, parents)
  const conflicts = getNewScheduleConflicts(plan, { tasks, dependencies })
  const blocking = conflicts.filter(c => c.severity === 'error')
  if (blocking.length) throw new StatusInputError(blocking.slice(0, 4).map(c => c.message).join('。') + '。请调整任务填报或先处理排程冲突。')
  const warnings = conflicts.map(c => c.message)
  const stages = { ...source.stages }
  const beforeSummaries = computeSummaryProgressMap(plan.tasks, date, mode)
  const summaries = computeSummaryProgressMap(tasks, date, mode)
  let completed = 0, total = 0, shifted = 0
  const records = tasks.map((task): StatusRecord => {
    const before = initial.get(task.id)!
    const check = checks.get(task.id)
    const kind = !active.has(task.id) ? 'inactive' : parents.has(task.id) ? 'summary' : task.is_milestone ? 'milestone' : 'task'
    const beforeStart = toDateTimeStr(before.start_date), beforeEnd = toDateTimeStr(before.end_date)
    const moved = beforeStart !== toDateTimeStr(task.start_date) || beforeEnd !== toDateTimeStr(task.end_date)
    if (moved) {
      const problem = invalidScheduleField({ ...task }, { ...before })
      if (problem) throw new StatusInputError('「' + task.name + '」' + problem)
      if ((task.duration ?? 0) > 2147483647) throw new StatusInputError('「' + task.name + '」工期过长，请核实剩余时间')
    }
    const projected = summaries.get(task.id) ?? computeTaskProgress(task, date, mode)
    const percent = check ? check.completed ? 100 : Math.min(99, projected) : projected
    if (check) {
      stages[task.id] = check.completed ? stages[task.id] === 'closed' ? 'closed' : 'done' : percent ? 'in_progress' : 'open'
    }
    const stage: BoardStage = stages[task.id] ?? (percent >= 100 ? 'done' : percent ? 'in_progress' : 'open')
    if (kind === 'task' || kind === 'milestone') {
      total++
      if (stage === 'done' || stage === 'closed') completed++
      if (moved && !check) shifted++
    }
    return { taskId: task.id, kind, beforeStart, beforeEnd,
      beforePercent: beforeSummaries.get(task.id) ?? computeTaskProgress(before, date, mode),
      assignees: source.assignees?.[task.id] ?? (task.assignee ? [task.assignee] : []), percent, stage, check, moved }
  })
  return { tasks, records, stages, warnings, summary: {
    hourly, mode, progress: computeProjectProgressPercent(tasks, date, mode), total, completed,
    due: due.length, unfinished: unfinished.length, shifted, baselineName: plan.planBaseline?.sourceVersionName ?? null,
  } }
}
