import type {Task} from '../types'
import {isCalendarDate} from './taskDateFilter'

export function leafTasks(tasks: Task[]): Task[] {
  const active = tasks.filter(t => !t.is_deleted)
  const parents = new Set(active.map(t => t.parent_id))
  return active.filter(t => !parents.has(t.id))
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
