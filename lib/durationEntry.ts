import { MIN_PER_HOUR } from './clientTime'
import type { ProjectSettings } from './projectSettings'
import { durationFromMinutes, minutesPerStep, parseWorkDuration, workdayMinutes } from './workCalendar'

export type DurationUnit = ProjectSettings['durationStep']
export type DurationEntry = { value: string; unit: DurationUnit }

/** The Gantt column and its filter use the same working minutes for every
 * role. A partial day is shown entirely in hours, never rounded up. */
export function ganttDurationLabel(minutes:number, config:ProjectSettings):string {
  const day=workdayMinutes(config.calendar)
  if(minutes%day===0)return String(minutes/day)+'天'
  return String(Number((minutes/MIN_PER_HOUR).toFixed(6)))+'小时'
}

/** The form starts in days. Reopening a shorter task must not round away hours.
 * Editors who explicitly configured weeks or months keep that preference. */
export function durationEntry(value: string, config: ProjectSettings): DurationEntry {
  const unit = config.durationStep
  if (unit === 'week' || unit === 'month') return {value, unit}
  if (!value) return {value, unit:'day'}
  // A stored whole hour can appear as 0.333333 days in a saved day view.
  const minutes = parseWorkDuration(value, config, true) ?? Number(value) * minutesPerStep(config)
  return minutes % workdayMinutes(config.calendar) === 0
    ? {value:String(minutes / workdayMinutes(config.calendar)), unit:'day'}
    : {value:durationFromMinutes(minutes, {...config, durationStep:'hour'}), unit:'hour'}
}

/** Switching units changes the displayed number, never the amount of work. */
export function convertEntry(entry: DurationEntry, unit: DurationUnit, config: ProjectSettings): DurationEntry {
  if (unit === entry.unit || !entry.value) return {...entry, unit}
  const from = {...config, durationStep:entry.unit}
  const minutes = parseWorkDuration(entry.value, from, true) ?? Number(entry.value) * minutesPerStep(from)
  return {unit, value:durationFromMinutes(minutes, {...config, durationStep:unit})}
}

export function enteredHours(entry: DurationEntry, config: ProjectSettings): number | null {
  if (entry.unit === 'hour' && !Number.isSafeInteger(Number(entry.value))) return null
  const minutes = parseWorkDuration(entry.value, {...config, durationStep:entry.unit}, true)
  return minutes == null ? null : minutes / MIN_PER_HOUR
}
