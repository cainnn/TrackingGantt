import type { ProgressMode, Task, TaskCustomField } from '../types'
import { CUSTOM_FIELD_TYPES, taskCustomFields } from './taskCustomFields'
import { assignedNames, boardStage, workspaceProgress, BOARD_STAGES, type TaskMeta } from './projectWorkspace'
import { convertedLaborCents, resourceBudget } from './projectBudget'
import type { ResourceDirectory } from './teamWorkspace'

export const LIST_STAGES = { ...BOARD_STAGES, open: '打开' }
export const LIST_COLUMNS = [
  { key: 'assigned', label: '已分配' }, { key: 'start', label: '开始日期' },
  { key: 'stage', label: '状态' }, { key: 'budget', label: '预算' },
  { key: 'end', label: '完成日期' }, { key: 'progress', label: '完成比例' },
]
export const DEFAULT_LIST_COLUMNS = ['assigned', 'start', 'stage', 'budget']
export type ListGroup = 'stage' | 'assigned' | 'type'
export type ListSort = 'order' | 'name' | 'end' | 'progress'
export function listAssignees(task: Task, meta?: TaskMeta) {
  return assignedNames(task, meta).sort((a,b) => a.localeCompare(b,'zh-CN'))
}

// Each task belongs to one assignment group, including tasks shared by multiple people.
export function groupListTasks(tasks: Task[], meta: Record<string, TaskMeta>, date: string | null, by: ListGroup | null, sort: ListSort, reverse: boolean, mode: ProgressMode = 'auto', settings?: import('./projectSettings').ProjectSettings | null) {
  const groups = new Map<string, { key: string; label: string; tasks: Task[] }>()
  const sorted = [...tasks].sort((a,b) => {
    let order = a.order_index - b.order_index
    if (sort === 'name') order = a.name.localeCompare(b.name,'zh-CN')
    if (sort === 'end') order = (a.end_date || '9999').localeCompare(b.end_date || '9999')
    if (sort === 'progress') order = workspaceProgress(b,meta,date,mode,settings) - workspaceProgress(a,meta,date,mode,settings)
    return reverse ? -order : order
  })
  for (const task of sorted) {
    let key = 'all', label = '所有任务'
    if (by === 'stage') {
      const stage = boardStage(task,meta,date,mode,settings)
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

export function listBudgetCents(directory: ResourceDirectory, tasks: Task[] = [], settings?: import('./projectSettings').ProjectSettings | null,
  meta: Record<string,TaskMeta> = {}) {
  const taskById = new Map(tasks.map(t => [t.id, t]))
  const resources = new Map(directory.resources.map(r => [r.id,r]))
  const costs = new Map<string, number>()
  for(const task of tasks) {
    const carried=convertedLaborCents(meta[task.id])
    if(carried && !task.is_deleted)costs.set(task.id,carried)
  }
  for (const assignment of directory.assignments) {
    const resource = resources.get(assignment.resource_id)
    if (!resource) continue
    const { cents } = resourceBudget(resource, assignment.quantity, taskById.get(assignment.task_id), settings)
    costs.set(assignment.task_id, (costs.get(assignment.task_id) ?? 0) + cents)
  }
  return costs
}

// Reuse a list column's format, never another task's identity or value.
export function canAddListField(fields: TaskCustomField[], source: TaskCustomField) {
  return !source.archived && fields.length < 100 &&
    !fields.some(f => f.name.trim().toLocaleLowerCase() === source.name.trim().toLocaleLowerCase())
}

export function newListField(source: TaskCustomField, id: string): TaskCustomField {
  const { name, type, unit, options } = source
  return { id, name, type, ...(unit && {unit}), ...(options && {options:[...options]}) }
}

// Definitions belong to individual tasks. Only the column layout is shared across rows.
export function listAttributeColumns(tasks: Task[], legacy?: TaskCustomField[]) {
  type Column = { key: string; label: string; definition: TaskCustomField; byTask: Map<string,TaskCustomField> }
  const byKey = new Map<string,Column>()
  const previousKeys = new Map<string,Set<string>>()
  const names = new Map<string,number>()
  for (const task of tasks) {
    if (task.is_deleted) continue
    for (const field of taskCustomFields(task,legacy)) {
      if (field.archived) continue
      const key = 'attribute:'+JSON.stringify([field.name,field.type,field.unit??''])
      let column = byKey.get(key)
      if (!column) {
        column = { key, label:field.name, definition:field, byTask:new Map() }
        byKey.set(key,column)
        names.set(field.name,(names.get(field.name)??0)+1)
      }
      column.byTask.set(task.id,field)
      const oldKey = 'field:'+field.id
      const keys = previousKeys.get(oldKey)
      if (keys) keys.add(key)
      else previousKeys.set(oldKey,new Set([key]))
    }
  }
  for (const column of byKey.values()) {
    const f = column.definition
    if ((names.get(f.name)??0)>1 || LIST_COLUMNS.some(c=>c.label===f.name) || f.name==='任务名称') {
      column.label = f.name+'（'+[CUSTOM_FIELD_TYPES[f.type],f.unit].filter(Boolean).join(' · ')+'）'
    }
  }
  function resolve(keys:string[]) {
    return [...new Set(keys.flatMap(key=>previousKeys.has(key)?[...previousKeys.get(key)!]:[key]))]
  }
  // Keep existing ID-based selections working when an individual task renames its attribute.
  function persist(key:string) {
    const column=byKey.get(key)
    if (!column) return [key]
    const ids=[...new Set([...column.byTask.values()].map(f=>'field:'+f.id))]
    return ids.every(id=>previousKeys.get(id)?.size===1)?ids:[key]
  }
  return { byKey, resolve, persist }
}
