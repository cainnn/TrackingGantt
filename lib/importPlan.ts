import type { TaskCustomField, TaskCustomValues } from '../types'
import type { TaskMeta } from './projectWorkspace'
import { isCalendarDate } from './taskDateFilter'

export type ResourceTarget = { kind: 'member'; id: string } | { kind:'resource'; id:string } | { kind: 'new'; name: string }
export type ImportDetails = {
  meta?: Pick<TaskMeta, 'stage' | 'priority' | 'effortHours' | 'color'>
  assignments?: ResourceTarget[]
}

export interface ImportTask {
  imported?: ImportDetails
  assignmentNames?: string[]
  task_code: string
  level: number
  parent_task_code: string
  name: string
  assignee: string | null
  start_date: string | null
  end_date: string | null
  duration: number | null
  is_milestone: boolean
  auto_schedule: boolean
  note: string | null
  custom_fields?: TaskCustomField[]
  custom_values?: TaskCustomValues
  percent_done?: number | null
  constraint_type?: string | null
  constraint_date?: string | null
  rollup?: boolean
  inactive?: boolean
  project_boundary?: string | null
  status?: string | null
  deadline?: string | null
  baseline_end_date?: string | null
}

export interface ImportDep {
  from_task_code: string
  to_task_code: string
  type: number
  lag: number
  active?: boolean
}

export interface ImportProjectLine {
  name: string
  line_date: string
  color: string
  visible: boolean
}

export interface ParseResult {
  customFields?: TaskCustomField[]
  tasks: ImportTask[]
  dependencies: ImportDep[]
  statusDate?: string | null
  projectLines?: ImportProjectLine[]
}

export const MAX_IMPORT_TASKS = 10000
export const MAX_IMPORT_LINKS = 50000
export const MAX_IMPORT_FILE = 20 * 1024 * 1024
export interface ImportValidationError {
  type: 'circular_parent' | 'circular_dep' | 'date_inverted' | 'date_invalid' | 'date_range' |
    'orphan_parent' | 'deep_parent' | 'dup_dep' | 'orphan_dep' | 'invalid_code' | 'invalid_dep' | 'invalid_name' | 'invalid_value'
  message: string
  taskCodes?: string[]
}

export function validPlanDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.test(value)
    && isCalendarDate(value.slice(0, 10))
}

// Use an explicit stack so a long chain from a spreadsheet cannot overflow the browser or Node stack.
function firstCycle(edges: Map<string, string[]>): string[] | undefined {
  const done = new Set<string>(), path = new Map<string, number>()
  for (const start of edges.keys()) {
    if (done.has(start)) continue
    const stack = [{ code: start, cursor: 0 }]
    while (stack.length) {
      const current = stack[stack.length - 1]
      path.set(current.code, stack.length - 1)
      const next = edges.get(current.code)?.[current.cursor++]
      if (next === undefined) {
        done.add(current.code)
        path.delete(current.code)
        stack.pop()
      } else if (path.has(next)) {
        return stack.slice(path.get(next)).map(t => t.code).concat(next)
      } else if (!done.has(next)) stack.push({ code: next, cursor: 0 })
    }
  }
}

export function validateImportData(tasks: Omit<ImportTask,'level'>[], dependencies: ImportDep[]): ImportValidationError[] {
  const errors: ImportValidationError[] = []
  const byCode = new Set<string>()
  const parents = new Map<string, string[]>(), successors = new Map<string, string[]>()
  const links = new Set<string>()
  let min = '', max = ''
  for (const t of tasks) {
    const code = t.task_code, taskCodes = [code]
    if (!code?.trim() || code.length > 50 || code !== code.trim() || byCode.has(code)) {
      errors.push({ type: 'invalid_code', message: `任务编码「${code}」为空、重复或超过 50 个字符`, taskCodes })
    }
    if (!t.name?.trim() || t.name.length > 255)
      errors.push({ type: 'invalid_name', message: '任务名称不能为空或超过 255 个字符', taskCodes })
    if (t.duration != null && (!Number.isSafeInteger(t.duration) || t.duration < 0 || t.duration > 3650 * 1440))
      errors.push({ type: 'invalid_value', message: '工期须在 0 到 3650 天之间', taskCodes })
    if (t.percent_done != null && (!Number.isInteger(t.percent_done) || t.percent_done < 0 || t.percent_done > 100))
      errors.push({ type: 'invalid_value', message: '完成比例须为 0 到 100 的整数', taskCodes })
    byCode.add(code)
    for (const value of [t.start_date, t.end_date, t.deadline, t.constraint_date, t.baseline_end_date]) {
      if (value != null && !validPlanDate(value))
        errors.push({ type: 'date_invalid', message: `任务「${t.name}」的日期 ${value} 无效`, taskCodes })
    }
    if (t.start_date && t.end_date && wallMinutes(t.start_date) > wallMinutes(t.end_date))
      errors.push({ type: 'date_inverted', message: `任务「${t.name}」开始晚于完成`, taskCodes })
    for (const date of [t.start_date, t.end_date]) if (date && validPlanDate(date)) {
      if (!min || date < min) min = date
      if (!max || date > max) max = date
    }
  }
  if (min && max && wallMinutes(max) - wallMinutes(min) > 3650 * 1440)
    errors.push({ type: 'date_range', message: '任务日期跨度超过 3650 天，请检查起止日期' })
  for (const t of tasks) {
    if (!t.parent_task_code) continue
    if (!byCode.has(t.parent_task_code))
      errors.push({ type: 'orphan_parent', message: `找不到父任务 ${t.parent_task_code}`, taskCodes: [t.task_code] })
    parents.set(t.task_code, [t.parent_task_code])
  }
  // Bound the nesting before passing it to the editor's tree rendering and summary logic.
  const parentCycle=firstCycle(parents)
  if (parentCycle) errors.push({type:'circular_parent',taskCodes:parentCycle,message:`父任务循环引用，涉及 ${parentCycle.slice(0,8).join(' → ')}`})
  else {
    const depths=new Map<string,number>()
    for (const code of parents.keys()) {
      const chain:string[]=[]
      let key=code
      while (!depths.has(key) && parents.has(key)) { chain.push(key); key=parents.get(key)![0] }
      let depth=depths.get(key) ?? 1
      while (chain.length) depths.set(chain.pop()!,++depth)
      if (depth>50) {
        errors.push({type:'deep_parent',taskCodes:[code],message:'任务层级不能超过 50 层'})
        break
      }
    }
  }
  if (dependencies.length>MAX_IMPORT_LINKS)
    return [...errors,{type:'invalid_dep',message:'一次最多导入 5 万条依赖，请拆分文件'}]
  for (const d of dependencies) {
    const from = d.from_task_code, to = d.to_task_code, taskCodes = [to]
    const label = `${from} → ${to}`, key = JSON.stringify([from, to])
    if (!byCode.has(from) || !byCode.has(to))
      errors.push({ type: 'orphan_dep', message: `依赖 ${label} 引用了不存在的任务`, taskCodes })
    if (from === to || ![0, 1, 2, 3].includes(d.type) || !Number.isSafeInteger(d.lag) || Math.abs(d.lag) > 3650 * 1440)
      errors.push({ type: 'invalid_dep', message: `依赖 ${label} 请检查前置任务、类型和间隔`, taskCodes })
    if (links.has(key)) errors.push({ type: 'dup_dep', message: `依赖 ${label} 重复`, taskCodes })
    links.add(key)
    if (d.active === false) continue
    if (!successors.has(from)) successors.set(from, [])
    successors.get(from)!.push(to)
  }
  const cycle = firstCycle(successors)
  if (cycle) errors.push({ type:'circular_dep', taskCodes: cycle, message: `依赖循环引用，涉及 ${cycle.slice(0, 8).join(' → ')}` })
  return errors
}

// Local plan values denote wall time, regardless of the operating system's timezone.
export function wallMinutes(value: string): number {
  return Date.parse(value + (value.length === 10 ? 'T00:00:00Z' : 'Z')) / 60000
}
export function shiftWallTime(value: string, delta: number) {
  return new Date((wallMinutes(value) + delta) * 60000).toISOString().slice(0, 19)
}
export function hasSubdayTiming(plan: ParseResult) {
  return plan.tasks.some(t => (t.duration ?? 0) % 1440 !== 0 ||
    [t.start_date, t.end_date, t.deadline, t.constraint_date].some(v => v && wallMinutes(v) % 1440 !== 0))
    || plan.dependencies.some(d => d.lag % 1440 !== 0) || !!(plan.statusDate && wallMinutes(plan.statusDate) % 1440)
}


export interface ImportDirectory {
  teamId: string
  members: {id:string; username:string}[]
  resources: {id:string; name:string; kind:string; linked:boolean}[]
}
