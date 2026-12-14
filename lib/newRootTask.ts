import type { Task } from '../types'
import { toDateTimeStr } from './clientTime'
import { defaultTaskSchedule } from './clientTaskEdit'
import { uuid } from './uuid'

export function newRootTask(projectId: string, tasks: Task[], statusDate: string | null, isMinute: boolean, name: string, settings?: import('./projectSettings').ProjectSettings | null): Task {
  const fmtD = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
  const statusDateStr = toDateTimeStr(statusDate)
  const startD = statusDateStr ? new Date(statusDateStr) : new Date()
  if (isMinute) startD.setMinutes(0, 0, 0)
  else startD.setHours(0, 0, 0, 0)
  const endD = new Date(startD)
  if (isMinute) endD.setMinutes(endD.getMinutes() + 60)
  else endD.setDate(endD.getDate() + 1)
  const startStr = isMinute ? toDateTimeStr(startD)! : fmtD(startD)
  const endStr = isMinute ? toDateTimeStr(endD)! : fmtD(endD)

  const rootTasks = tasks.filter(t => t.parent_id === null)
  const nextIndex = rootTasks.length > 0 ? Math.max(...rootTasks.map(t => t.order_index)) + 1 : 0
  const maxCode = tasks.reduce((m, t) => {
    const n = parseInt(t.task_code, 10)
    return !isNaN(n) && n > m ? n : m
  }, 0)
  return {
    id: uuid(),
    project_id: projectId,
    task_code: String(maxCode + 1),
    name,
    parent_id: null,
    assignee: null,
    start_date: startStr, end_date: endStr,
    duration: isMinute ? 60 : 1440,
    ...(settings ? defaultTaskSchedule(startStr, isMinute, false, settings) : {}),
    duration_unit: isMinute ? 'minute' : 'day',
    percent_done: 0, is_milestone: false, note: null,
    order_index: nextIndex,
    auto_schedule: true,
    constraint_type: 'asap',
    constraint_date: null,
    status: null,
    rollup: false,
    inactive: false,
    project_boundary: 'ask',
    baseline_end_date: null,
    original_start_date: null,
    original_end_date: null,
    deadline: null,
    is_deleted: false,
    deleted_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }
}
