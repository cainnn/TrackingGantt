import type { Task } from '../types'
import { assignedNames, boardStage, BOARD_STAGES, type TaskMeta } from './projectWorkspace'
import { computeTimeBasedPercent } from './projectProgress'
import { resourceCost, type ResourceDirectory } from './teamWorkspace'

export const LIST_STAGES = { ...BOARD_STAGES, open: '打开' }
export const LIST_COLUMNS = [
  { key: 'assigned', label: '已分配' }, { key: 'start', label: '开始日期' },
  { key: 'stage', label: '状态' }, { key: 'budget', label: '预算' },
  { key: 'end', label: '完成日期' }, { key: 'progress', label: '状态日期进度' },
]
export const DEFAULT_LIST_COLUMNS = ['assigned', 'start', 'stage', 'budget']
export type ListGroup = 'stage' | 'assigned' | 'type'
export type ListSort = 'order' | 'name' | 'end' | 'progress'
export function listAssignees(task: Task, meta?: TaskMeta) {
  return [...new Set([...assignedNames(task, meta), ...(meta?.virtualNames ?? [])])].sort((a,b) => a.localeCompare(b,'zh-CN'))
}

// Each task belongs to one assignment group, including tasks shared by multiple people.
export function groupListTasks(tasks: Task[], meta: Record<string, TaskMeta>, date: string | null, by: ListGroup | null, sort: ListSort, reverse: boolean) {
  const groups = new Map<string, { key: string; label: string; tasks: Task[] }>()
  const sorted = [...tasks].sort((a,b) => {
    let order = a.order_index - b.order_index
    if (sort === 'name') order = a.name.localeCompare(b.name,'zh-CN')
    if (sort === 'end') order = (a.end_date || '9999').localeCompare(b.end_date || '9999')
    if (sort === 'progress') order = computeTimeBasedPercent(b,date) - computeTimeBasedPercent(a,date)
    return reverse ? -order : order
  })
  for (const task of sorted) {
    let key = 'all', label = '所有任务'
    if (by === 'stage') {
      const stage = boardStage(task,meta,date)
      key = stage
      label = LIST_STAGES[stage]
    } else if (by === 'assigned') {
      const names = listAssignees(task,meta[task.id])
      key = JSON.stringify(names)
      label = names.join('、') || '未分配'
    } else if (by === 'type') {
      key = task.is_milestone ? 'milestone' : 'task'
      label = task.is_milestone ? '里程碑' : '普通任务'
    }
    const group = groups.get(key)
    if (group) group.tasks.push(task)
    else groups.set(key,{key,label,tasks:[task]})
  }
  if (by === 'stage') return Object.keys(LIST_STAGES).flatMap(key => groups.get(key) ?? [])
  return [...groups.values()].sort((a,b) => a.label.localeCompare(b.label,'zh-CN'))
}

export function listBudgetCents(directory: ResourceDirectory) {
  const resources = new Map(directory.resources.map(r => [r.id,r]))
  const costs = new Map<string, number>()
  for (const assignment of directory.assignments) {
    const resource = resources.get(assignment.resource_id)
    if (!resource) continue
    const cents = Math.round(100 * resourceCost(resource.kind,resource.rate,assignment.quantity))
    costs.set(assignment.task_id, (costs.get(assignment.task_id) ?? 0) + cents)
  }
  return costs
}
