import type { Task } from '../types'
import { MIN_PER_DAY as DAY } from './clientTime'
import { scheduleMinute } from './scheduleAnalysis'
import type { ProjectSettings, WorkCalendar } from './projectSettings'

/** The database stores elapsed minutes and an exclusive end date. Work units
 * exist only at the calendar boundary. All arithmetic uses civil dates. */
export const workdayMinutes = (c: WorkCalendar) =>
  (c.endHour - c.startHour - ((c.breakEnd ?? 0) - (c.breakStart ?? 0))) * 60

export function isFullWeek(c: WorkCalendar) {
  return c.weekdays.length === 7 && workdayMinutes(c) === DAY && !c.exceptions.length
}

const midnight = (minute: number) => Math.floor(minute / DAY) * DAY
const weekday = (day: number) => ((day + 4) % 7 + 7) % 7

export function civilTime(minute: number) {
  const date = new Date(minute * 60000)
  return Number.isFinite(date.getTime()) && date.getUTCFullYear() > 0 && date.getUTCFullYear() <= 9999
    ? date.toISOString().slice(0, 19) : null
}

export function calendarDay(c: WorkCalendar, day: number, personal?: number[]): boolean {
  const key = c.exceptions.length ? civilTime(day * DAY)?.slice(0, 10) : null
  const exception = key && c.exceptions.find(d => d.date === key)
  return exception ? exception.working : (personal ?? c.weekdays).includes(weekday(day))
}

/** Count whole working days on [first, last), including make-up days. */
export function workdayCount(c: WorkCalendar, first: number, last: number, personal?: number[]) {
  if (first >= last) return 0
  const week = personal ?? c.weekdays
  const weeks = Math.floor((last - first) / 7)
  let result = weeks * week.length
  for (let d = first + weeks * 7; d < last; d++) if (week.includes(weekday(d))) result++
  for (const exception of c.exceptions) {
    const d = Date.parse(exception.date + 'T00:00:00Z') / 86400000
    if (d >= first && d < last) result += Number(exception.working) - Number(week.includes(weekday(d)))
  }
  return result
}

function shifts(c: WorkCalendar): [number, number][] {
  return c.breakStart == null || c.breakEnd == null ? [[c.startHour * 60, c.endHour * 60]]
    : [[c.startHour * 60, c.breakStart * 60], [c.breakEnd * 60, c.endHour * 60]]
}

export function workingMinutes(c: WorkCalendar, start: number, end: number, personal?: number[]): number {
  if (end <= start) return 0
  if (!personal && isFullWeek(c)) return end - start
  const first = midnight(start), last = midnight(end)
  const partial = (base: number) => calendarDay(c, base / DAY, personal)
    ? shifts(c).reduce((n, [a, b]) => n + Math.max(0, Math.min(end, base + b) - Math.max(start, base + a)), 0) : 0
  return partial(first) + (last === first ? 0 : partial(last) +
    workdayCount(c, first / DAY + 1, last / DAY, personal) * workdayMinutes(c))
}

type DatedTask = Pick<Task, 'start_date' | 'end_date' | 'duration'> & Partial<Pick<Task, 'is_milestone'>>
export function taskWorkMinutes(t: DatedTask, c: WorkCalendar) {
  if (t.is_milestone || t.duration === 0) return 0
  const start = scheduleMinute(t.start_date), end = scheduleMinute(t.end_date)
  if (start == null || end == null || end <= start) return Math.max(0, t.duration ?? 0)
  return workingMinutes(c, start, end)
}

export function minutesPerStep(settings: ProjectSettings) {
  const { calendar, durationStep } = settings
  const day = workdayMinutes(calendar)
  if (durationStep === 'hour') return 60
  if (durationStep === 'day') return day
  return day * calendar.weekdays.length * (durationStep === 'month' ? 4 : 1)
}

export function durationValue(task: DatedTask, settings: ProjectSettings) {
  if (task.duration == null) return ''
  return durationFromMinutes(taskWorkMinutes(task, settings.calendar), settings)
}

export function durationFromMinutes(minutes: number, settings: ProjectSettings) {
  return String(Number((minutes / minutesPerStep(settings)).toFixed(6)))
}

/** Round only representational noise from displaying e.g. 1/7 week. */
export function parseWorkDuration(value: string, settings: ProjectSettings, hourly: boolean): number | null {
  const raw = Number(value) * minutesPerStep(settings)
  const quantum = hourly ? 60 : workdayMinutes(settings.calendar)
  const minutes = Math.round(raw / quantum) * quantum
  if (!Number.isSafeInteger(minutes) || minutes <= 0 || Math.abs(raw - minutes) > 0.04) return null
  return minutes
}

export type ScheduleSpan = { start_date: string; end_date: string; duration: number }
export function civilSpan(start: number, end: number): ScheduleSpan | null {
  const start_date = civilTime(start), end_date = civilTime(end)
  return start_date && end_date && start <= end ? { start_date, end_date, duration: end - start } : null
}

/** Retain whole-day boundaries for day plans unless the entered duration or
 * the fixed edge calls for a specific hour. */
export function spanForDuration(edge: string | null, work: number, c: WorkCalendar, hourly: boolean, reverse = false) {
  const anchor = scheduleMinute(edge)
  if (anchor == null) return null
  return spanForWork(edge, work, c, hourly || anchor % DAY !== 0 || work % workdayMinutes(c) !== 0, reverse)
}

/** Find the first/last working slot at the anchor, then consume work in the given direction. */
export function spanForWork(anchor: string | null, work: number, c: WorkCalendar, hourly: boolean, reverse = false): ScheduleSpan | null {
  const at = scheduleMinute(anchor)
  const perDay = workdayMinutes(c)
  if (at == null || !Number.isSafeInteger(work) || work < 0 || (!hourly && work % perDay !== 0)) return null
  const direction = reverse ? -1 : 1
  const ranges: [number, number][] = hourly ? shifts(c) : [[0, DAY]]
  if (reverse) ranges.reverse()
  let day = midnight(at - Number(reverse)) / DAY
  let remaining = hourly ? work : work / perDay * DAY
  if (!Number.isSafeInteger(remaining) || remaining > 366 * 10000 * DAY || !civilTime(at + direction * remaining)) return null
  let origin: number | null = null
  // At least one weekday is active; each exception can remove at most one.
  const limit = (Math.ceil(work / perDay) + c.exceptions.length + 2) * 7
  for (let i = 0; i < limit; i++, day += direction) {
    if (!calendarDay(c, day)) continue
    for (const [lo, hi] of ranges) {
      const start = day * DAY + lo, end = day * DAY + hi
      const edge = reverse ? Math.min(end, at) : Math.max(start, at)
      const available = reverse ? edge - start : end - edge
      if (available <= 0 || (!hourly && available !== DAY)) continue
      origin ??= edge
      if (remaining <= available) {
        const endpoint = edge + direction * remaining
        return reverse ? civilSpan(endpoint, origin) : civilSpan(origin, endpoint)
      }
      remaining -= available
    }
    // Do not jump over an exception, but skip whole weeks after the last one.
    const pastExceptions = !c.exceptions.length || (reverse ? civilTime(day * DAY)! <= c.exceptions[0].date
      : civilTime(day * DAY)! >= c.exceptions.at(-1)!.date)
    if (pastExceptions) {
      const weekly = (hourly ? perDay : DAY) * c.weekdays.length
      const skip = Math.floor((remaining - 1) / weekly)
      if (skip > 0) {
        remaining -= skip * weekly
        day += direction * 7 * skip
        i += 7 * skip
      }
    }
  }
  return null
}

/** Preserve the previous number of working days (or hours) on a calendar change.
 * A task entirely on a former day off must not collapse to a milestone. */
export function movedWork(t: DatedTask, oldCalendar: WorkCalendar, next: WorkCalendar, hourly: boolean) {
  const work = taskWorkMinutes(t, oldCalendar)
  if (t.is_milestone || t.duration === 0) return 0
  if (hourly) return work || Math.max(60, t.duration ?? 0)
  const days = work ? Math.ceil(work / workdayMinutes(oldCalendar)) : Math.max(1, Math.round((t.duration ?? 0) / DAY))
  return days * workdayMinutes(next)
}
