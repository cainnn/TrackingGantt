import type { TimeGranularity } from '../types'

/** Older database rows and exported plans may still use the minute identifier. */
export function projectGranularity(value: unknown): TimeGranularity {
  return value === 'hour' || value === 'minute' ? 'hour' : 'day'
}

export function isHourlyProject(value: unknown): boolean {
  return projectGranularity(value) === 'hour'
}

export function isWholeHour(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value % 60 === 0
}

/** Midnight remains a date-only value on a day-scale timeline. */
export function hasHourTime(date?:string|null) {
  return !!date && /[T ](?:0[1-9]|1\d|2[0-3]):00(?::00(?:\.0+)?)?$/.test(date)
}

export function hasHourBoundary(task: {start_date?:string|null; end_date?:string|null}) {
  return hasHourTime(task.start_date) || hasHourTime(task.end_date)
}

/** Dates are wall-clock values, independent of the server's time zone. */
function offHourDate(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const time = /[T ]\d{2}:(\d{2})(?::(\d{2}(?:\.\d+)?))?/.exec(value)
  return !!time && (Number(time[1]) !== 0 || Number(time[2] ?? 0) !== 0)
}

function wallTime(value: unknown): string {
  const time = String(value ?? '').replace(' ', 'T')
  return time.length === 16 ? time + ':00' : time
}

export function invalidScheduleField(next: Record<string, unknown>, previous: Record<string, unknown> = {}): string | null {
  for (const key of ['start_date', 'end_date', 'status_date', 'constraint_date', 'deadline']) {
    const value = next[key]
    if (offHourDate(value) && wallTime(value) !== wallTime(previous[key])) return '排期时间须为整点'
  }
  for (const key of ['duration', 'lag']) {
    const value = next[key]
    if (value != null && Number(value) !== previous[key] && !isWholeHour(Number(value))) {
      return key === 'lag' ? '依赖间隔须为整数小时' : '工期须为整数小时'
    }
  }
  return null
}
