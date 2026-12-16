import type { Task } from '../types'
import { MIN_PER_DAY } from './clientTime'
import { scheduleMinute } from './scheduleAnalysis'
import { calendarDay, civilSpan, civilTime, movedWork, spanForWork } from './workCalendar'
import { taskDays } from './workloadDays'
import type { WorkCalendar } from './projectSettings'

export type CalendarEdit = 'move' | 'end'

// Calendar cells represent civil days. A midnight end belongs to the preceding
// cell; hourly plans end at the end of the last work shift on the chosen day.
export function calendarEdit(task: Task, edge: CalendarEdit, delta: number,
  hourly: boolean, calendar?: WorkCalendar, autoSchedule = true): Task | null {
  const occupied = taskDays(task)
  const start = scheduleMinute(task.start_date), end = scheduleMinute(task.end_date)
  if (!Number.isSafeInteger(delta) || !delta || !occupied || start === null || end === null ||
    task.is_deleted || task.inactive || (edge === 'end' && task.is_milestone)) return null
  let day = (edge === 'end' ? occupied.end : occupied.start) + delta
  const direction = edge === 'end' || delta < 0 ? -1 : 1
  if (calendar) {
    // At least one weekday is configured, but exceptions can cover whole weeks.
    const limit = 7 * (calendar.exceptions.length + 1)
    for (let i=0; i<limit && !calendarDay(calendar,day); i++) day += direction
    if (!calendarDay(calendar,day)) return null
  }
  const shift = (day - occupied.start) * MIN_PER_DAY
  const span = edge === 'end'
    ? civilSpan(start, day * MIN_PER_DAY + (hourly && calendar ? calendar.endHour*60 : MIN_PER_DAY))
    : calendar
      ? spanForWork(civilTime(start+shift), movedWork(task,calendar,calendar,hourly), calendar, hourly)
      : civilSpan(start + shift, end + shift)
  if (!span || (!task.is_milestone && span.duration < (hourly ? 60 : MIN_PER_DAY)) ||
      (scheduleMinute(span.start_date) === start && scheduleMinute(span.end_date) === end)) return null
  // Use the same scheduling rule as dragging a Gantt bar. A new explicit start
  // is manual. Extending only the finish keeps the dependency-controlled start.
  return {...task, ...span, ...(edge === 'move' && autoSchedule ? { auto_schedule:false } : {})}
}
