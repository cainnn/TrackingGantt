import { isCalendarDate } from './taskDateFilter'

export const DURATION_STEPS = { hour: '小时', day: '天', week: '周', month: '月' } as const
export const PROGRESS_WEIGHTS = { duration: '持续时间', count: '任务数量' } as const
export const WORKLOAD_MODES = {
  duration: '固定持续时间',
  estimate: '固定估算',
  both: '固定持续时间和估算',
} as const
export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
export interface WorkCalendar {
  weekdays: number[]
  startHour: number
  endHour: number
  breakStart: number | null
  breakEnd: number | null
  exceptions: { date: string; working: boolean }[]
}
export interface ProjectSettings {
  calendar: WorkCalendar
  autoSchedule: boolean
  autoBudget: boolean
  durationStep: keyof typeof DURATION_STEPS
  progressWeight: keyof typeof PROGRESS_WEIGHTS
  workloadMode: keyof typeof WORKLOAD_MODES
  resourceCalendar: boolean
}

export const fullWeek = (): WorkCalendar => ({
  weekdays: [0, 1, 2, 3, 4, 5, 6], startHour: 0, endHour: 24, breakStart: null, breakEnd: null, exceptions: [],
})

/** Unconfigured plans retain the previous engine, resource costs and allocations. */
export function projectSettings(settings?: ProjectSettings | null, hourly = false): ProjectSettings {
  return settings ?? { calendar: fullWeek(), autoSchedule: true, autoBudget: true, durationStep: hourly ? 'hour' : 'day',
    progressWeight: 'duration', workloadMode: 'both', resourceCalendar: false }
}

/** Calendar and axis stay unchanged. The default display and the personal
 * reporting API use working hours, including when a member enters days. */
export function durationSettings(settings?: ProjectSettings | null, personal = false): ProjectSettings {
  const config = projectSettings(settings, true)
  return personal && config.durationStep !== 'hour' ? {...config, durationStep:'hour'} : config
}

export class SettingsError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new SettingsError(message)
}
function object(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.includes(k)) && keys.every(k => Object.hasOwn(value, k)), '项目设置字段不完整或无法识别')
}
function isHour(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 24
}
function option<T extends Record<string, string>>(options: T, value: unknown): value is keyof T {
  return typeof value === 'string' && Object.hasOwn(options, value)
}
export function validateCalendar(raw: unknown): WorkCalendar {
  object(raw, ['weekdays', 'startHour', 'endHour', 'breakStart', 'breakEnd', 'exceptions'])
  const { weekdays, startHour, endHour, breakStart, breakEnd, exceptions } = raw
  check(Array.isArray(weekdays) && weekdays.length >= 1 && weekdays.length <= 7 &&
    weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6) && new Set(weekdays).size === weekdays.length, '请至少选择一个工作日，工作日不能重复')
  check(isHour(startHour) && isHour(endHour) && startHour < endHour, '工作结束时间须晚于开始时间')
  check((breakStart === null && breakEnd === null) || (isHour(breakStart) && isHour(breakEnd) &&
    startHour < breakStart && breakStart < breakEnd && breakEnd < endHour), '休息时段须在工作时段之内，且结束时间晚于开始时间')
  check(Array.isArray(exceptions) && exceptions.length <= 366, '最多可设置 366 个特殊日期')
  const dates = new Set<string>()
  const days = exceptions.map(day => {
    object(day, ['date', 'working'])
    check(isCalendarDate(day.date) && typeof day.working === 'boolean', '请选择有效的特殊日期和工作状态')
    check(!dates.has(day.date), '特殊日期不可重复')
    dates.add(day.date)
    return { date: day.date, working: day.working }
  })
  return { weekdays: [...weekdays].sort(), startHour, endHour, breakStart, breakEnd, exceptions: days.sort((a, b) => a.date.localeCompare(b.date)) }
}
export function validateProjectSettings(raw: unknown): ProjectSettings {
  object(raw, ['calendar', 'autoSchedule', 'autoBudget', 'durationStep', 'progressWeight', 'workloadMode', 'resourceCalendar'])
  const { autoSchedule, autoBudget, durationStep, progressWeight, workloadMode, resourceCalendar } = raw
  check(typeof autoSchedule === 'boolean' && typeof autoBudget === 'boolean' && typeof resourceCalendar === 'boolean', '无效的项目开关')
  check(option(DURATION_STEPS, durationStep) && option(PROGRESS_WEIGHTS, progressWeight) && option(WORKLOAD_MODES, workloadMode), '无效的工期、进度或工作负载选项')
  check(!resourceCalendar || workloadMode === 'estimate', '仅固定估算模式可以启用资源日历')
  return { calendar: validateCalendar(raw.calendar), autoSchedule, autoBudget, durationStep, progressWeight, workloadMode, resourceCalendar }
}

export function settingsEqual(a?: ProjectSettings | null, b?: ProjectSettings | null) {
  if (a === b || (!a && !b)) return true
  return !!a && !!b && JSON.stringify(validateProjectSettings(a)) === JSON.stringify(validateProjectSettings(b))
}

export function calendarLabel(calendar: WorkCalendar) {
  const { weekdays, startHour, endHour, breakStart, breakEnd } = calendar
  const days = weekdays.length > 2 && weekdays.at(-1)! - weekdays[0] === weekdays.length - 1
    ? WEEKDAYS[weekdays[0]] + ' - ' + WEEKDAYS[weekdays.at(-1)!] : weekdays.map(d => WEEKDAYS[d]).join('、')
  return days + ' | ' + startHour + ':00-' + (breakStart === null ? '' : breakStart + ':00、' + breakEnd + ':00-') + endHour + ':00'
}

export function settingsSummary(settings?: ProjectSettings | null) {
  if (!settings) return '原有项目设置'
  const s = settings
  return [calendarLabel(s.calendar), ...s.calendar.exceptions.map(d => d.date + (d.working ? ' 上班' : ' 休息')),
    '自动调度' + (s.autoSchedule ? '开启' : '关闭'), s.autoBudget ? '自动预算' : '手动预算', '工期单位为' + DURATION_STEPS[s.durationStep],
    '按' + PROGRESS_WEIGHTS[s.progressWeight] + '汇总进度', WORKLOAD_MODES[s.workloadMode], ...(s.resourceCalendar ? ['使用资源日历'] : [])].join('，')
}
