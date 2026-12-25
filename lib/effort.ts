import type { Task } from '../types'
import type { LoadMember } from './workloadCalendar'
import type { ProjectSettings, WorkCalendar } from './projectSettings'
import type { Resource, TaskMeta, WorkspaceData } from './projectWorkspace'
import { MIN_PER_DAY } from './clientTime'
import { hasHourBoundary } from './projectPrecision'
import { scheduleMinute } from './scheduleAnalysis'
import { calendarDay, civilTime, movedWork, spanForWork, workdayMinutes, workingMinutes, type ScheduleSpan } from './workCalendar'

export interface ScheduleOptions {
  /** Live status-mode cutoff, normalized to a date or an exact hour. */
  statusDate?: string | null
  members?: LoadMember[]
  isMinute?: boolean
  settings?: ProjectSettings | null
  workspace?: Pick<WorkspaceData, 'taskMeta' | 'resources'>
}
export interface EffortAssignment extends Resource { hours: number | null }

export function taskEfforts(t: Task, meta: TaskMeta | undefined, resources: Resource[], members?: LoadMember[]): EffortAssignment[] {
  const member = (name: string, hours?: number | null) => ({
    name, hours: hours ?? null, hoursPerDay: 8, ...resources.find(r => r.name === name),
  })
  if (meta?.people?.length) return meta.people.map(p => {
    const info=members?.find(m=>m.id===p.userId)
    const name=info?.username??p.username
    const override=resources.find(r=>r.name===name)??resources.find(r=>r.name===p.username)
    return { hoursPerDay:8, ...(override??info?.calendar), name, hours:p.unestimated?null:p.hours }
  })
  return [member(meta?.people ? '未分配' : t.assignee?.trim() || '未分配', meta?.effortHours)]
}

export function allocationCalendar(settings: ProjectSettings, person?: Resource): WorkCalendar {
  const c = settings.calendar
  if (!settings.resourceCalendar || settings.workloadMode !== 'estimate' || !person || person.name === '未分配') return c
  return { ...c, weekdays: person.workdays ?? [1, 2, 3, 4, 5] }
}

export function capacityPerDay(settings: ProjectSettings, person?: Resource) {
  return Math.min(person?.hoursPerDay ?? 8, workdayMinutes(settings.calendar) / 60)
}

/** Clock time inside partial days counts only until the assigned capacity is used. */
export function capacityInSpan(task: Task, settings: ProjectSettings, person: Resource, day?: number) {
  const a = scheduleMinute(task.start_date), b = scheduleMinute(task.end_date)
  if (a == null || b == null || b <= a || task.is_milestone) return 0
  const calendar = allocationCalendar(settings, person)
  const capacity = capacityPerDay(settings, person)
  const hoursOn = (d: number) => {
    const start = d * MIN_PER_DAY
    if (start >= b || start + MIN_PER_DAY <= a || !calendarDay(calendar, d)) return 0
    return Math.min(capacity, workingMinutes(calendar, Math.max(start, a), Math.min(start + MIN_PER_DAY, b)) / 60)
  }
  if (day !== undefined) return hoursOn(day)
  const first = Math.floor(a / MIN_PER_DAY), last = Math.floor((b - 1) / MIN_PER_DAY)
  if (first === last) return hoursOn(first)
  const full = workingMinutes(calendar, (first + 1) * MIN_PER_DAY, last * MIN_PER_DAY) / workdayMinutes(calendar)
  return hoursOn(first) + full * capacity + hoursOn(last)
}

export function estimatedHours(t: Task, settings: ProjectSettings | null | undefined, person: EffortAssignment) {
  if (settings?.workloadMode !== 'duration' || person.name === '未分配') return person.hours
  return capacityInSpan(t, settings, person)
}

/** Undefined means there is no estimate to apply. Null means a real
 * assignment cannot be scheduled, so callers must not use a shorter fallback. */
export function estimateSpan(t: Task, anchor: string, options: ScheduleOptions, reverse = false): ScheduleSpan | null | undefined {
  const { settings, workspace, isMinute } = options
  if (!settings || settings.workloadMode !== 'estimate' || !workspace || t.is_milestone) return undefined
  const entry = workspace.taskMeta[t.id]
  const assignments = [...taskEfforts(t, entry, workspace.resources, options.members), ...(entry?.labor ?? [])].filter(p => p.hours && p.hours > 0)
  if (!assignments.length) return undefined
  let result: ScheduleSpan | null = null
  for (const person of assignments) {
    const c = allocationCalendar(settings, person), daily = capacityPerDay(settings, person)
    if (!daily || !c.weekdays.length) return null
    const perDay = workdayMinutes(c)
    let work = Math.ceil(person.hours! / daily) * perDay
    if (isMinute) {
      // The first shift can be shorter than a full working day.
      const edge = spanForWork(anchor, 0, c, true, reverse)
      if (!edge) return null
      const at = scheduleMinute(edge.start_date)!
      const midnight = Math.floor((at - Number(reverse)) / MIN_PER_DAY) * MIN_PER_DAY
      const first = reverse ? workingMinutes(c, midnight, at) : workingMinutes(c, at, midnight + MIN_PER_DAY)
      const rest = person.hours! - Math.min(first / 60, daily)
      const whole = Math.max(0, Math.ceil(rest / daily) - 1)
      work = rest <= 0 ? Math.ceil(person.hours!) * 60 : first + whole * perDay + Math.ceil(rest - whole * daily) * 60
    }
    const span = spanForWork(anchor, work, c, !!isMinute, reverse)
    if (!span) return null
    const start: string = result && result.start_date < span.start_date ? result.start_date : span.start_date
    const end: string = result && result.end_date > span.end_date ? result.end_date : span.end_date
    result = { start_date: start, end_date: end, duration: scheduleMinute(end)! - scheduleMinute(start)! }
  }
  return result
}

export function moveToWork(t: Task, anchor: string, options: ScheduleOptions, reverse = false, previous?: WorkCalendar) {
  const { settings, isMinute } = options
  if (!settings) return null
  const estimate = estimateSpan(t, anchor, options, reverse)
  if (estimate !== undefined) return estimate
  const c = settings.calendar
  const hourly = !!isMinute || hasHourBoundary(t)
  return spanForWork(anchor, movedWork(t, previous ?? c, c, hourly), c, hourly, reverse)
}

/** FF and SF are lower bounds on completion. If the bound falls on a day
 * off, the previous working finish is too early. Move one working slot on. */
export function startForFinish(t: Task, finish: string, options: ScheduleOptions, atLeast = true) {
  const span = moveToWork(t, finish, options, true)
  if (!span || !atLeast || span.end_date >= finish) return span?.start_date ?? null
  const next = civilTime(scheduleMinute(span.start_date)! + (options.isMinute ? 60 : MIN_PER_DAY))
  return next ? moveToWork(t, next, options)?.start_date ?? null : null
}
