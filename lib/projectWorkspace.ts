import type { ProgressMode, Task } from '../types'
import type { ProjectSettings } from './projectSettings'
import { MAX_BUDGET_CENTS } from './projectBudget'
export { workload, combinedWorkload, type LoadCell } from './resourceWorkload'
export { dayNumber, dayString, workday, workingDays, leafTasks, taskDays, calendarTasks } from './workloadDays'
import { computeTaskProgress, dueAt, progressWindow } from './projectProgress'

export const PROJECT_HEALTH = {
  none: { label: '无状态', color: '#d4d9de', text: '#36434d' },
  on_track: { label: '按计划进行', color: '#deefdc', text: '#326637' },
  at_risk: { label: '有风险', color: '#fbefce', text: '#8c6400' },
  off_track: { label: '偏离计划', color: '#f7dede', text: '#bc2929' },
} as const
export type ProjectHealth = keyof typeof PROJECT_HEALTH
export function isProjectHealth(value: unknown): value is ProjectHealth { return typeof value === 'string' && Object.hasOwn(PROJECT_HEALTH, value) }
export const BOARD_STAGES = { open: '待处理', in_progress: '进行中', done: '已完成', closed: '已关闭' } as const
export type BoardStage = keyof typeof BOARD_STAGES
export const TASK_PRIORITIES = { urgent: '紧急', high: '高', normal: '普通', low: '低' } as const
export type TaskPriority = keyof typeof TASK_PRIORITIES
export interface PersonAllocation {
  userId:string; username:string; displayName?:string; hours:number
  /** No labor estimate has been entered, including for self-created tasks. */
  unestimated?:boolean
  convertedCostCents?:number; dailyHours?:import('./workloadCalendar').DailyHours
}
export interface TaskMeta {
  /** Derived from dependencies for live views and snapshots, never accepted in a patch. */
  waitingFor?: string[]
  /** Only populated from a saved status review, never writable by a client. */
  frozenPercent?: number
  color?: string | null
  virtualNames?: string[]
  /** Derived from project labor assignments, never accepted from workspace patches. */
  labor?: import('./effort').EffortAssignment[]
  people?: PersonAllocation[]
  /** Server-issued project invitation. Never use this label to grant access or report progress. */
  pendingAssignee?: {inviteId:string;name:string}
  stage?: BoardStage
  /** Before automatic tracking updated the board. Null means the manual stage follows reported progress. */
  manualStage?: BoardStage | null
  priority?: TaskPriority
  effortHours?: number | null
  budgetCents?: number | null
}
export function assignedNames(task: Pick<Task, 'assignee'>, meta?: TaskMeta): string[] {
  const people=meta?.people?.map(person => person.displayName||person.username) ?? (task.assignee ? [task.assignee] : [])
  if (!people.length && meta?.pendingAssignee) people.push(meta.pendingAssignee.name+'（待接受）')
  return [...new Set([...people,...(meta?.virtualNames ?? [])])]
}
export interface Resource { workdays?:number[]; name: string; hoursPerDay: number }
export interface WorkspaceData { revision: number; taskMeta: Record<string, TaskMeta>; resources: Resource[] }
export const emptyWorkspace = (): WorkspaceData => ({ revision: 0, taskMeta: {}, resources: [] })
export function validateTaskMeta(value: unknown): TaskMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('任务流程数据无效')
  const v = value as Record<string, unknown>
  if (Object.keys(v).some(k => !['stage', 'effortHours','color','priority','budgetCents'].includes(k))) throw new Error('不支持的任务流程字段')
  if (v.priority !== undefined && (typeof v.priority !== 'string' || !Object.hasOwn(TASK_PRIORITIES, v.priority))) throw new Error('任务优先级无效')
  if(v.color!=null && (typeof v.color!=='string'||!/^#[a-f0-9]{6}$/i.test(v.color))) throw new Error('任务颜色无效')
  if (v.stage !== undefined && (typeof v.stage !== 'string' || !Object.hasOwn(BOARD_STAGES, v.stage))) throw new Error('任务流程状态无效')
  if (v.budgetCents != null && (typeof v.budgetCents !== 'number' || !Number.isSafeInteger(v.budgetCents) ||
    v.budgetCents < 0 || v.budgetCents > MAX_BUDGET_CENTS)) throw new Error('手动预算须为有效的非负金额，精确到分')
  if (v.effortHours != null && (typeof v.effortHours !== 'number' || !Number.isFinite(v.effortHours) || v.effortHours < 0 || v.effortHours > 100000)) throw new Error('预计工时须为 0–100000 小时')
  return v as TaskMeta
}
export function validateResources(value: unknown): Resource[] {
  if (!Array.isArray(value) || value.length > 500) throw new Error('最多支持 500 位人员')
  const names = new Set<string>()
  return value.map(r => {
    if (!r || typeof r.name !== 'string' || !r.name.trim() || r.name.trim().length > 100 || typeof r.hoursPerDay !== 'number' || !Number.isFinite(r.hoursPerDay) || r.hoursPerDay < 0 || r.hoursPerDay > 24) throw new Error('人员姓名及每日容量（0–24小时）无效')
    const name = r.name.trim()
    if (names.has(name)) throw new Error('人员姓名不可重复')
    names.add(name)
    if (r.workdays === undefined) return { name, hoursPerDay: r.hoursPerDay }
    if (!Array.isArray(r.workdays) || r.workdays.some((d:unknown) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)
        || new Set(r.workdays).size !== r.workdays.length) throw new Error('人员工作日无效')
    return { name, hoursPerDay: r.hoursPerDay, workdays: [...r.workdays].sort() }
  })
}
export function storedStage(entry: TaskMeta | undefined, mode: ProgressMode) {
  return mode === 'manual' && entry?.manualStage !== undefined ? entry.manualStage ?? undefined : entry?.stage
}

/** Never promote a completion derived from a date into a manual report. */
export function withStage(entry: TaskMeta | undefined, stage: BoardStage, mode: ProgressMode): TaskMeta {
  const next = { ...entry, stage }
  if (mode === 'manual') delete next.manualStage
  else if (entry?.manualStage === undefined) next.manualStage = entry?.stage ?? null
  return next
}

export function finishedStage(stage: BoardStage) {
  return stage === 'done' || stage === 'closed'
}

/** The only distinction a percentage cannot encode is done vs archived. */
export function reportedStage(percent: number | null | undefined, preferred?: BoardStage): BoardStage {
  if (percent === 100) return preferred === 'closed' ? 'closed' : 'done'
  return (percent ?? 0) > 0 ? 'in_progress' : 'open'
}

/** Moving a card starts work without guessing how much has been done. */
export function reportedPercent(stage: BoardStage, current: number | null | undefined): number {
  if (stage === 'open') return 0
  if (finishedStage(stage)) return 100
  return current && current > 0 && current < 100 ? current : 1
}

/** In automatic mode a board edit can archive a completed task or organize
 * unfinished work. Only moving the dates may cross the completion boundary. */
export function acceptsStage(task: Pick<Task, 'end_date'>, stage: BoardStage, statusDate: string | null,
  mode: ProgressMode = 'auto') {
  if (mode !== 'auto' || !statusDate || !task.end_date) return true
  return finishedStage(stage) === dueAt(task.end_date, progressWindow(statusDate))
}

export function workspaceProgress(task: Task, meta: Record<string, TaskMeta>, statusDate: string | null, mode: ProgressMode = 'auto', settings?: ProjectSettings | null) {
  const entry = meta[task.id]
  if (entry?.frozenPercent != null) return entry.frozenPercent
  if (mode === 'auto' && entry?.waitingFor?.length) return 0
  return computeTaskProgress(task, statusDate, mode, settings)
}

export function boardStage(task: Task, meta: Record<string, TaskMeta>, statusDate: string | null, mode: ProgressMode = 'auto', settings?: ProjectSettings | null): BoardStage {
  const entry = meta[task.id]
  if (entry?.frozenPercent != null) return entry.stage ?? reportedStage(entry.frozenPercent)
  if (mode === 'auto' && entry?.waitingFor?.length) return 'open'
  const stage = storedStage(entry, mode) ?? (task.initialStage && Object.hasOwn(BOARD_STAGES, task.initialStage) ? task.initialStage : undefined)
  if (mode === 'manual') return reportedStage(task.percent_done, stage)
  if (stage && acceptsStage(task, stage, statusDate, mode)) return stage
  const p = computeTaskProgress(task, statusDate, mode, settings)
  return p >= 100 ? 'done' : p > 0 ? 'in_progress' : 'open'
}
