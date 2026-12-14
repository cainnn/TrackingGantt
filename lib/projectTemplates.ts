import type { ProgressMode, TimeGranularity } from '../types'
import type { SaveBaseline } from './clientSave'
import { projectGranularity } from './projectPrecision'
import { taskCustomFields } from './taskCustomFields'
import { isCalendarDate } from './taskDateFilter'

export interface TemplateSummary {
  id: string
  name: string
  description: string
  taskCount: number
  dependencyCount: number
  milestoneCount: number
  startDate: string | null
  granularity: TimeGranularity
  progressMode: ProgressMode
}

export interface TemplateOptions {
  includeNotes: boolean
  includeValues: boolean
}

/** Explicit allowlist. Project IDs, assignments, completion, baselines, audit and collaboration data stay behind. */
export function makeProjectTemplate(plan: SaveBaseline, granularity: unknown, options: TemplateOptions) {
  const live = plan.tasks.filter(t => !t.is_deleted)
  const ids = new Set(live.map(t => t.id))
  const tasks = live.map(t => ({
    id: t.id, parent_id: t.parent_id && ids.has(t.parent_id) ? t.parent_id : null,
    task_code: t.task_code, name: t.name, order_index: t.order_index,
    start_date: t.start_date, end_date: t.end_date, duration: t.duration, duration_unit: t.duration_unit,
    original_start_date: t.original_start_date, original_end_date: t.original_end_date,
    is_milestone: t.is_milestone, auto_schedule: t.auto_schedule ?? true,
    constraint_type: t.constraint_type, constraint_date: t.constraint_date, deadline: t.deadline,
    rollup: !!t.rollup, inactive: !!t.inactive, project_boundary: t.project_boundary ?? 'ask',
    custom_fields: taskCustomFields(t, plan.customFields), custom_values: options.includeValues ? t.custom_values ?? {} : {},
    note: options.includeNotes ? t.note : null,
  }))
  const dependencies = plan.dependencies.filter(d => ids.has(d.from_task_id) && ids.has(d.to_task_id))
    .map(d => ({ from_task_id: d.from_task_id, to_task_id: d.to_task_id, type: d.type, lag: d.lag, active: d.active ?? true }))
  const lines = (plan.lines ?? []).map(({ name, line_date, color, visible }) => ({ name, line_date, color, visible }))
  let startDate: string | null = null
  for (const t of tasks) {
    const date = t.start_date?.slice(0, 10)
    if (date && (!startDate || date < startDate)) startDate = date
  }
  return {
    version: 1, tasks, dependencies, lines, startDate, granularity: projectGranularity(granularity),
    progressMode: plan.progressMode ?? 'auto', settings: plan.projectSettings ?? null, customFields: plan.customFields ?? [],
  }
}

export type ProjectTemplate = ReturnType<typeof makeProjectTemplate>
export class TemplateError extends Error {}

/** Use civil dates to move the entire template by the same number of calendar days, including across DST.
 * Explicit holidays and user-entered custom field values remain literal. */
export function instantiateTemplate(source: ProjectTemplate, startDate: unknown, newId: () => string) {
  if (source.version !== 1) throw new TemplateError('模板格式不受支持，请重新另存模板')
  let offset = 0
  if (startDate != null) {
    if (!source.startDate || !isCalendarDate(source.startDate) || !isCalendarDate(startDate) || startDate.startsWith('0000')) {
      throw new TemplateError('请检查模板的开始日期')
    }
    offset = Date.parse(startDate) - Date.parse(source.startDate)
  }
  const shift = (value: string) => {
    if (!offset) return value
    const date = new Date(Date.parse(value.slice(0, 10)) + offset)
    if (!(date.getUTCFullYear() > 0 && date.getUTCFullYear() < 10000)) throw new TemplateError('任务或项目线超出可用日期范围')
    return date.toISOString().slice(0, 10) + value.slice(10)
  }
  const optional = (value?: string | null) => value ? shift(value) : null
  const ids = new Map(source.tasks.map(t => [t.id, newId()]))
  function mapped(id: string) {
    const value = ids.get(id)
    if (!value) throw new TemplateError('模板存在无效任务关联，请核对源项目')
    return value
  }
  const tasks = source.tasks.map(t => ({
    ...t, id: mapped(t.id), parent_id: t.parent_id ? mapped(t.parent_id) : null,
    start_date: optional(t.start_date), end_date: optional(t.end_date),
    original_start_date: optional(t.original_start_date), original_end_date: optional(t.original_end_date),
    deadline: optional(t.deadline), constraint_date: optional(t.constraint_date),
  }))
  const dependencies = source.dependencies.map(d => ({ ...d, from_task_id: mapped(d.from_task_id), to_task_id: mapped(d.to_task_id) }))
  const lines = source.lines.map(l => ({ ...l, line_date: shift(l.line_date) }))
  return { tasks, dependencies, lines }
}
