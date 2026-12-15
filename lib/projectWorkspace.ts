import type { ProgressMode, Task } from '../types'
import type { ProjectSettings } from './projectSettings'
import { allocationCalendar, capacityInSpan, capacityPerDay, estimatedHours, taskEfforts } from './effort'
import { calendarDay } from './workCalendar'
import { MAX_BUDGET_CENTS } from './projectBudget'
import { isCalendarDate } from './taskDateFilter'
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
export interface PersonAllocation { userId:string; username:string; hours:number; convertedCostCents?:number }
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
  stage?: BoardStage
  /** Before automatic tracking updated the board. Null means the manual stage follows reported progress. */
  manualStage?: BoardStage | null
  priority?: TaskPriority
  effortHours?: number | null
  budgetCents?: number | null
}
export function assignedNames(task: Pick<Task, 'assignee'>, meta?: TaskMeta): string[] {
  const people=meta?.people?.map(person => person.username) ?? (task.assignee ? [task.assignee] : [])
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
export function leafTasks(tasks: Task[]): Task[] {
  const active = tasks.filter(t => !t.is_deleted)
  const parents = new Set(active.map(t => t.parent_id))
  return active.filter(t => !parents.has(t.id))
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
  if (entry?.frozenPercent != null && entry.stage) return entry.stage
  if (mode === 'auto' && entry?.waitingFor?.length) return 'open'
  const stage = storedStage(entry, mode) ?? (task.initialStage && Object.hasOwn(BOARD_STAGES, task.initialStage) ? task.initialStage : undefined)
  if (mode === 'manual') return reportedStage(task.percent_done, stage)
  if (stage && acceptsStage(task, stage, statusDate, mode)) return stage
  const p = computeTaskProgress(task, statusDate, mode, settings)
  return p >= 100 ? 'done' : p > 0 ? 'in_progress' : 'open'
}
// Calendar-day arithmetic deliberately uses UTC only for date parts, avoiding DST drift.
export function dayNumber(value: string | null | undefined): number | null {
  if (!value || !isCalendarDate(value.slice(0, 10))) return null
  const result = Date.parse(value.slice(0, 10) + 'T00:00:00Z')
  return Number.isFinite(result) ? Math.floor(result / 86400000) : null
}
export function dayString(day: number): string { return new Date(day * 86400000).toISOString().slice(0, 10) }
export function workday(day: number, calendar?:number[]): boolean { const d = new Date(day * 86400000).getUTCDay(); return calendar?calendar.includes(d):d !== 0 && d !== 6 }
export function workingDays(start: number, end: number, calendar?:number[]): number {
  if (end < start) return 0
  const n = end - start + 1, weeks = Math.floor(n / 7)
  let result = weeks * (calendar?.length??5)
  for (let i = weeks * 7; i < n; i++) if (workday(start + i,calendar)) result++
  return result
}
// End at 00:00 is exclusive for duration tasks; milestones occupy their date.
export function taskDays(t: Task): { start: number; end: number } | null {
  const start = dayNumber(t.start_date), end = dayNumber(t.end_date)
  if (start == null || end == null || end < start) return null
  const midnight = /^00:00(?::00(?:\.0+)?)?$/.test(t.end_date?.slice(11) || '00:00')
  return { start, end: !t.is_milestone && end > start && midnight ? end - 1 : end }
}
export function calendarTasks(tasks: Task[], day: number): Task[] {
  return leafTasks(tasks).filter(t => { const span = taskDays(t); return !!span && span.start <= day && span.end >= day })
}
export interface LoadCell { taskIds: string[]; hours: number; missingEstimates: number; capacity: number }
/** Calculate in project working time when a project has explicit rules.
 * Distribute fixed estimates at capacity until exhausted. Show any excess on
 * the last assigned day so under-allocation stays visible. */
function configuredWorkload(tasks: Task[], meta: Record<string, TaskMeta>, resources: Resource[], start: number, days: number, settings: ProjectSettings) {
  const assignments = leafTasks(tasks).filter(t => !t.inactive).flatMap(task =>
    taskEfforts(task, meta[task.id], resources).map(person => ({
      task, person, span: taskDays(task), total: capacityInSpan(task, settings, person),
      effort: estimatedHours(task, settings, person),
    })))
  const names = [...new Set([...resources.map(r => r.name), ...assignments.map(a => a.person.name)])]
  return names.sort((a, b) => a.localeCompare(b, 'zh-CN')).map(name => {
    const person = resources.find(p => p.name === name) ?? {name, hoursPerDay:8}
    const calendar = allocationCalendar(settings, person)
    const assigned = assignments.filter(a => a.person.name === name)
    return { name, cells: Array.from({length: days}, (_, i): LoadCell => {
      const day = start + i
      const capacity = name === '未分配' || !calendarDay(calendar,day) ? 0 : capacityPerDay(settings,person)
      const cell: LoadCell = { capacity, hours:0, taskIds:[], missingEstimates:0 }
      for (const { task, span, effort, total } of assigned) {
        if (!span || day < span.start || day > span.end) continue
        const today = capacityInSpan(task, settings, person, day)
        if (total && !today) continue
        let hours = 0
        if (effort == null) cell.missingEstimates++
        else if (!total) hours = effort / (span.end - span.start + 1)
        else if (settings.workloadMode === 'estimate') {
          const prior = day === span.start ? 0 : capacityInSpan({ ...task, end_date: dayString(day) }, settings, person)
          const remaining = Math.max(0, effort - prior)
          if (!remaining && effort > 0) continue
          hours = prior + today >= total - 1e-8 ? remaining : Math.min(today,remaining)
        } else hours = effort * today / total
        cell.taskIds.push(task.id)
        cell.hours += hours
      }
      return cell
    }) }
  })
}
export function workload(tasks: Task[], meta: Record<string, TaskMeta>, resources: Resource[], start: number, days = 14, settings?: ProjectSettings | null) {
  if (settings) return configuredWorkload(tasks, meta, resources, start, days, settings)
  const leaves = leafTasks(tasks).filter(t => !t.inactive)
  const spans=leaves.flatMap(task=>{
    const span=taskDays(task),entry=meta[task.id]
    if(entry?.people?.length)return entry.people.map(person=>({task,span,name:person.username,effort:person.hours}))
    const name=entry?.people?'未分配':task.assignee?.trim()||'未分配'
    return [{task,span,name,effort:entry?.effortHours}]
  })
  const names=[...new Set([...resources.map(r=>r.name),...spans.map(row=>row.name)])].sort((a,b)=>a.localeCompare(b,'zh-CN'))
  return names.map(name => ({ name, cells: Array.from({ length: days }, (_, i): LoadCell => {
    const day = start + i
    const resource=resources.find(r=>r.name===name)
    const capacity = name === '未分配' || !workday(day,resource?.workdays) ? 0 : resource?.hoursPerDay ?? 8
    const assigned = spans.filter(({name: assignee, span}) => assignee === name && span && span.start <= day && span.end >= day)
    let hours = 0, missingEstimates = 0
    for (const { effort, span } of assigned) {
      if (effort == null) { missingEstimates++; continue }
      const count = workingDays(span!.start, span!.end,resource?.workdays)
      // Weekend-only work is shown on its scheduled days, with zero normal capacity.
      if (count ? workday(day,resource?.workdays) : true) hours += effort / (count || span!.end - span!.start + 1)
    }
    return { taskIds: assigned.map(x => x.task.id), hours, missingEstimates, capacity }
  }) }))
}

// Each project's calendar determines its hours. A shared person's daily capacity is counted once.
export function combinedWorkload(tasks:Task[],meta:Record<string,TaskMeta>,calendars:Record<string,Resource[]>,start:number,days:number,settings?:Record<string,ProjectSettings|null|undefined>) {
  const byProject = new Map<string,Task[]>()
  for(const t of tasks){
    const group=byProject.get(t.project_id)
    if(group)group.push(t);else byProject.set(t.project_id,[t])
  }
  const combined=new Map<string,LoadCell[]>()
  for(const project of new Set([...byProject.keys(),...Object.keys(calendars)])){
    for(const row of workload(byProject.get(project)??[],meta,calendars[project]??[],start,days,settings?.[project])){
      const existing=combined.get(row.name)
      if(!existing){combined.set(row.name,row.cells);continue}
      row.cells.forEach((cell,i)=>{
        const total=existing[i]
        total.taskIds.push(...cell.taskIds)
        total.hours+=cell.hours
        total.missingEstimates+=cell.missingEstimates
        total.capacity=Math.min(total.capacity,cell.capacity)
      })
    }
  }
  return [...combined].sort(([a],[b])=>a.localeCompare(b,'zh-CN')).map(([name,cells])=>({name,cells}))
}
