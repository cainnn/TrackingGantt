import type { WorkCalendar } from './projectSettings'

const DAY = 1440
const mod7 = (value: number) => ((value % 7) + 7) % 7
export const civilDayNumber = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000
export const civilOffset = (d: Date, originDay: number) =>
  civilDayNumber(d) - originDay + (d.getHours() * 60 + d.getMinutes()) / DAY

/** A day-scale view of the calendar. Input days are offsets from the chart
 * origin. Hidden dates share a boundary with the next visible day. Nothing
 * here changes task dates, project calendars or scheduling rules. */
export function workingDayAxis(originDay: number, calendar?: WorkCalendar) {
  // Unconfigured charts historically highlight Saturday and Sunday. An
  // explicit calendar can make either day a working day, including exceptions.
  const weekdays = calendar?.weekdays ?? [1, 2, 3, 4, 5]
  const week = [0]
  for (let d = 0; d < 7; d++) {
    week.push(week[d] + Number(weekdays.includes(mod7(originDay + d + 4))))
  }
  const perWeek = week[7]
  if (!perWeek) throw new RangeError('项目工作周至少要有一个工作日')
  // Index exceptions once. Scrolling and pointer moves must not iterate
  // through a decade of dates or re-parse the exception list for every task.
  const exceptions = (calendar?.exceptions ?? []).map(({ date, working }) => {
    const day = Date.parse(date + 'T00:00:00Z') / 86400000 - originDay
    const i = mod7(day)
    return { day, change: Number(working) - (week[i + 1] - week[i]) }
  }).filter(item => item.change).sort((a,b) => a.day - b.day)
  const changes = [0]
  for (const item of exceptions) changes.push(changes.at(-1)! + item.change)
  function adjustmentsBefore(day: number) {
    let lo = 0, hi = exceptions.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (exceptions[mid].day < day) lo = mid + 1
      else hi = mid
    }
    return changes[lo]
  }
  const base = adjustmentsBefore(0)
  const boundary = (day: number) => Math.floor(day / 7) * perWeek + week[mod7(day)] + adjustmentsBefore(day) - base
  function column(offset: number) {
    const day = Math.floor(offset)
    const start = boundary(day)
    return offset === day ? start : start + (offset - day) * (boundary(day + 1) - start)
  }
  function offset(column: number) {
    if (!Number.isFinite(column)) return NaN
    const index = Math.floor(column)
    const estimate = Math.floor(index / perWeek) * 7
    const margin = (exceptions.length + 1) * 7
    let lo = estimate - margin, hi = estimate + margin
    // Choose the last date on the seam, e.g. Monday after a hidden weekend.
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (boundary(mid) <= index) lo = mid
      else hi = mid
    }
    return lo + (column - index)
  }
  function shiftMinutes(anchor: number, visibleMinutes: number, exclusiveEnd = false) {
    if (!visibleMinutes) return 0
    const target = Math.round(column(anchor) * DAY) + visibleMinutes
    // The storage end is exclusive. Friday's right edge is Saturday at
    // midnight even when the next column represents Monday.
    const previous = exclusiveEnd && target % DAY === 0
    const end = offset((target - Number(previous)) / DAY) * DAY + Number(previous)
    return Math.round(end - anchor * DAY)
  }
  return { column, offset, shiftMinutes }
}
