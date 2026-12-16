import type { Task } from '../types'
import { TASK_PRIORITIES, type TaskPriority } from './projectWorkspace'

export const BOARD_SORT = { order: '项目顺序', name: '任务名称', start: '开始日期', end: '结束日期', priority: '优先级', progress: '完成比例' }
export type BoardSort = keyof typeof BOARD_SORT
export type BoardGroup = 'stage' | 'priority' | 'assignee'
type OutlineNode = Pick<Task, 'id' | 'name' | 'parent_id' | 'is_deleted'>
type Position = Pick<Task, 'name' | 'start_date' | 'end_date'>

// Use only the visible tree. A limited member may have no parent records at all.
export function boardPaths(tasks: readonly OutlineNode[]) {
  const nodes = new Map(tasks.filter(task => !task.is_deleted).map(task => [task.id, task]))
  const paths = new Map<string, string>()
  for (const task of nodes.values()) {
    const chain = []
    const visited = new Set([task.id])
    let parent = task.parent_id && nodes.get(task.parent_id)
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id)
      chain.push(parent.name)
      parent = parent.parent_id && nodes.get(parent.parent_id)
    }
    paths.set(task.id, chain.reverse().join(' / '))
  }
  return paths
}

// Column order is a presentation preference within this grouping only.
// Keep late arrivals, such as an assignee added while the board is open.
export function boardColumns(groups: string[][], order: string[]) {
  const current = new Map(groups.map(g => [g[0], g]))
  const sorted: string[][] = []
  for (const key of order) {
    const entry = current.get(key)
    if (entry) { sorted.push(entry); current.delete(key) }
  }
  return [...sorted, ...current.values()]
}

export function moveBoardColumn(columns: string[][], key: string, destination: string) {
  const order = columns.map(([id]) => id)
  const from = order.indexOf(key), to = order.indexOf(destination)
  if (from >= 0 && to >= 0 && from !== to) {
    order.splice(from, 1)
    order.splice(to, 0, key)
  }
  return order
}

const rank = Object.keys(TASK_PRIORITIES)
const names = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function sortBoard<T extends {task:Position; progress:number; priority:TaskPriority}>(
  rows: T[], field: BoardSort, reverse: boolean,
) {
  const result = [...rows]
  if (field === 'order') return reverse ? result.reverse() : result
  const direction = reverse ? -1 : 1
  return result.sort((a, b) => {
    if (field === 'name') return direction * names.compare(a.task.name, b.task.name)
    if (field === 'progress') return direction * (a.progress - b.progress)
    if (field === 'priority') return direction * (rank.indexOf(a.priority) - rank.indexOf(b.priority))
    const key = field === 'start' ? 'start_date' : 'end_date'
    const x = a.task[key], y = b.task[key]
    if (!x || !y) return Number(!x) - Number(!y)
    return direction * x.localeCompare(y)
  })
}
