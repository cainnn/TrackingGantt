import type { ProjectSettings } from './projectSettings'
import { hasHourBoundary } from './projectPrecision'
import { parseWorkDuration, spanForDuration, spanForWork, workdayMinutes } from './workCalendar'
import type { Dependency, Task } from '@/types'
import { MIN_PER_DAY, MIN_PER_HOUR, SNAP_INTERVAL, alignHour, addMinutesStr, diffMinutesStr, toDateTimeStr } from './clientTime'

/** Automatic anchoring must preserve tasks that already started on an earlier day. */
export function hasPastStartDate(startDate: string | null | undefined, today: string | Date = new Date()): boolean {
  const start = toDateTimeStr(startDate)
  const current = toDateTimeStr(today)
  return !!start && !!current && start.slice(0, 10) < current.slice(0, 10)
}

export function normalizeScheduleDate(date: string | null | undefined, isMinute: boolean): string | null {
  return toDateTimeStr(isMinute ? date : date?.slice(0, 10))
}

// Both endpoints are normalized local calendar values. Count wall-clock
// hours so a clock change does not add or remove an hour from a day plan.
function calendarSpan(start: string, end: string) {
  return (Date.parse(end + 'Z') - Date.parse(start + 'Z')) / 60_000
}

export function scheduleDurationMinutes(startDate: string | null, endDate: string | null, isMinute: boolean): number | null {
  const start = toDateTimeStr(startDate)
  const end = toDateTimeStr(endDate)
  if (!start || !end) return null
  return isMinute ? diffMinutesStr(start, end) : calendarSpan(start, end)
}

export function defaultTaskSchedule(startDate: string | null, isMinute: boolean, isMilestone = false, settings?: ProjectSettings | null): Pick<Task, 'start_date' | 'end_date' | 'duration'> {
  const start = isMinute ? alignHour(startDate) : normalizeScheduleDate(startDate, false)
  if (settings) {
    const work = isMilestone ? 0 : isMinute ? MIN_PER_HOUR : workdayMinutes(settings.calendar)
    const span = spanForWork(start, work, settings.calendar, isMinute)
    if (span) return span
  }
  const duration = isMilestone ? 0 : isMinute ? MIN_PER_HOUR : MIN_PER_DAY
  return { start_date: start, end_date: addMinutesStr(start, duration), duration }
}

/** Clamp the resized edge and duration together so the stored span stays consistent. */
export function resizeTaskSchedule(task: Task, edge: 'start' | 'end', value: string, isMinute: boolean): Task {
  // A day-scale drag changes whole days, but the dependency can anchor the
  // original endpoint at any whole hour. Do not erase that offset on drop.
  let start = alignHour(edge === 'start' ? value : task.start_date)
  let end = alignHour(edge === 'end' ? value : task.end_date, 'end')
  if (!start || !end) return task
  const span = isMinute ? diffMinutesStr(start, end) : calendarSpan(start, end)
  if (!Number.isFinite(span)) return task
  const minimum = task.is_milestone ? 0 : isMinute || hasHourBoundary(task) ? SNAP_INTERVAL : MIN_PER_DAY
  const duration = task.is_milestone ? 0 : Math.max(minimum, span)
  if (duration !== span) {
    if (edge === 'start') start = addMinutesStr(end, -duration)
    else end = addMinutesStr(start, duration)
  }
  return { ...task, start_date: start, end_date: end, duration }
}

export function durationInputValue(duration: number | null, isMinute: boolean): string {
  if (duration == null) return ''
  return String(isMinute ? duration / MIN_PER_HOUR : Math.round(duration / MIN_PER_DAY))
}

/** Only active FS/SS predecessors control the start. Unlinked automatic tasks
 * have an editable start; their scheduling mode does not need to change. */
export function canEditTaskStart(task: Pick<Task, 'id' | 'auto_schedule'>, deps: Dependency[]): boolean {
  return task.auto_schedule === false || !deps.some(dep => dep.to_task_id === task.id && dep.active !== false && (dep.type === 2 || dep.type === 0))
}

/** Only active FF/SF predecessors control the finish. FS/SS tasks may change
 * their finish while preserving the dependency-controlled start and recomputing duration. */
export function canEditTaskEnd(task: Pick<Task, 'id' | 'auto_schedule'>, deps: Dependency[]): boolean {
  return task.auto_schedule === false || !deps.some(dep => dep.to_task_id === task.id && dep.active !== false && (dep.type === 3 || dep.type === 1))
}

/** Inline schedule inputs use project units; task durations always store minutes. */
export function buildTaskScheduleEdit(
  task: Task,
  deps: Dependency[],
  field: 'duration' | 'start_date' | 'end_date',
  value: string,
  isMinute: boolean,
  settings?: ProjectSettings | null,
): Partial<Task> {
  if (settings?.autoSchedule === false) deps = []
  const depType = deps.find(d => d.active !== false && d.to_task_id === task.id)?.type ?? -1
  const anchoredToEnd = task.auto_schedule !== false && (depType === 3 || depType === 1)
  const timed = isMinute || hasHourBoundary(task)
  const normalizeDate = (date: string | null) => normalizeScheduleDate(date, timed)

  if (field === 'duration') {
    if (settings) {
      const work = parseWorkDuration(value, settings, isMinute || settings.durationStep === 'hour')
      if (work == null) return {}
      const edge = anchoredToEnd ? task.end_date : task.start_date
      const span = spanForDuration(alignHour(edge, anchoredToEnd ? 'end' : 'start'), work, settings.calendar, isMinute, anchoredToEnd)
      return span && span.duration <= 2147483647 ? span : {}
    }
    const input = Number(value)
    if (!Number.isFinite(input) || !Number.isInteger(input) || input <= 0) return {}
    const duration = input * (isMinute ? MIN_PER_HOUR : MIN_PER_DAY)
    if (!Number.isSafeInteger(duration)) return {}
    const previous = anchoredToEnd ? task.end_date : task.start_date
    const anchor = alignHour(previous, anchoredToEnd ? 'end' : 'start')
    if (!anchor) return {}
    const date = addMinutesStr(anchor, anchoredToEnd ? -duration : duration)
    if (!date) return {}
    const aligned = anchor !== toDateTimeStr(previous) ? { [anchoredToEnd ? 'end_date' : 'start_date']: anchor } : {}
    return { ...aligned, ...(anchoredToEnd ? { duration, start_date: date } : { duration, end_date: date }) }
  }

  if (field === 'start_date' && !canEditTaskStart(task, deps)) return {}
  if (field === 'end_date' && !canEditTaskEnd(task, deps)) return {}
  const date = normalizeDate(value)
  if (!date || (timed && date !== alignHour(date))) return {}
  if (task.is_milestone) return { start_date: date, end_date: date, duration: 0 }
  const otherField = field === 'start_date' ? 'end_date' : 'start_date'
  const previous = normalizeDate(task[otherField])
  const other = timed ? alignHour(previous, otherField === 'end_date' ? 'end' : 'start') : previous
  const aligned = other !== previous ? { [otherField]: other } : {}
  const start = field === 'start_date' ? date : other
  const end = field === 'end_date' ? date : other
  const duration = scheduleDurationMinutes(start, end, isMinute) ?? task.duration
  return { ...aligned, [field]: date, duration: duration != null && duration > 0 ? duration : task.duration }
}
