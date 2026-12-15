import type { Dependency, PlanBaseline, ProgressMode, ProjectLine, Task, TaskCustomField } from '../types'
import type { ExportPayload } from './asposeTasksRunner'
import { computeTaskProgress, ganttProgressOverrides, progressDate } from './projectProgress'
import { waitingForPredecessors } from './statusScheduling'
import { toDateTimeStr } from './clientTime'
import { buildTaskOutline } from './taskOutline'

export interface GanttExportSource {
  name: string
  tasks: Task[]
  dependencies: Dependency[]
  chartRows: readonly string[]
  lines: ProjectLine[]
  fields?: TaskCustomField[]
  baseline?: PlanBaseline | null
  date: string | null
  start: string | null
  end: string | null
  settings?: import('./projectSettings').ProjectSettings | null
  mode: ProgressMode
  hourly: boolean
  frozenProgress?: { taskId: string; percent: number }[]
}

/** Use the same task order and progress as the chart, before its rendering window is applied. */
export function prepareGanttExport(source: GanttExportSource, scope: 'all' | 'chart') {
  const live = source.tasks.filter(task => !task.is_deleted)
  const at = progressDate(source.date, source.hourly)
  // A collapsed or filtered group still represents all its children.
  const progress = source.frozenProgress
    ? new Map(source.frozenProgress.map(record => [record.taskId, record.percent]))
    : ganttProgressOverrides(live, at, source.mode, source.settings, source.mode === 'auto'
      ? waitingForPredecessors(live, source.dependencies, at, source.hourly).keys() : [])
  const byId = new Map(live.map(task => [task.id, task]))
  const ids = scope === 'chart' ? new Set(source.chartRows.filter(id => byId.has(id))) : new Set(byId.keys())
  if (!ids.size) throw new Error(scope === 'chart' ? '当前图表没有任务，请调整筛选条件或导出整个项目。' : '项目中没有可导出的任务。')

  // Derive group identity before filtering so a folded group is still drawn as a summary.
  const summaryIds = new Set<string>()
  for (const t of live) if (t.parent_id && ids.has(t.parent_id)) summaryIds.add(t.parent_id)
  const tasks = Array.from(ids, (id, index) => {
    const task = byId.get(id)!
    return {
      ...task,
      order_index: scope === 'chart' ? index : task.order_index,
      parent_id: task.parent_id && ids.has(task.parent_id) ? task.parent_id : null,
      percent_done: progress.get(id) ?? computeTaskProgress(task, at, source.mode, source.settings),
    }
  })
  const dependencies = source.dependencies.filter(d => ids.has(d.from_task_id) && ids.has(d.to_task_id))
  return { ...source, tasks, dependencies, summaryIds, taskNumbers: buildTaskOutline(live).numbers }
}

/** Project files use task codes instead of the database IDs in the editor. */
export function projectFilePayload(plan: ReturnType<typeof prepareGanttExport>): ExportPayload {
  const codes = new Map(plan.tasks.map(task => [task.id, task.task_code]))
  const date = (value?: string | null) => toDateTimeStr(value ?? null)
  return {
    name: plan.name,
    start_date: date(plan.start),
    end_date: date(plan.end),
    status_date: date(plan.date),
    time_granularity: plan.hourly ? 'hour' : 'day',
    custom_fields: plan.fields ?? [],
    project_lines: plan.lines.map(({ name, line_date, color, visible }) => ({ name, line_date, color, visible })),
    tasks: plan.tasks.map(t => ({
      task_code: t.task_code, parent_task_code: t.parent_id ? codes.get(t.parent_id) ?? null : null,
      name: t.name, start_date: date(t.start_date), end_date: date(t.end_date), duration: t.duration,
      percent_done: t.percent_done, is_milestone: !!t.is_milestone, auto_schedule: t.auto_schedule !== false,
      note: t.note, assignee: t.assignee, custom_fields: t.custom_fields, custom_values: t.custom_values ?? {},
      constraint_type: t.constraint_type ?? null, constraint_date: date(t.constraint_date),
      rollup: !!t.rollup, inactive: !!t.inactive, deadline: date(t.deadline), order_index: t.order_index,
    })),
    dependencies: plan.dependencies.map(d => ({
      from_task_code: codes.get(d.from_task_id)!, to_task_code: codes.get(d.to_task_id)!,
      type: d.type, lag: d.lag, active: d.active !== false,
    })),
  }
}
