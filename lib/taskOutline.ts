import type { Task } from '../types'

type OutlineRow = { task: Task; level: number; hasChildren: boolean }

/** One full-project order for the grid, editor and dependency references.
 * Filtering and expansion are applied only after numbering all live siblings. */
export function buildTaskOutline(tasks: readonly Task[]) {
  const children = new Map<string | null, Task[]>()
  for (const task of tasks) {
    if (task.is_deleted) continue
    const parent = task.parent_id === task.id ? null : task.parent_id ?? null
    const siblings = children.get(parent)
    if (siblings) siblings.push(task)
    else children.set(parent, [task])
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.order_index - b.order_index)

  const numbers = new Map<string, string>()
  const rows: OutlineRow[] = []
  // Explicit stack keeps even a deeply nested imported plan off the JS call stack.
  const pending = [{ siblings: children.get(null) ?? [], index: 0, prefix: '' }]
  while (pending.length) {
    const group = pending[pending.length - 1]
    if (group.index === group.siblings.length) { pending.pop(); continue }
    const task = group.siblings[group.index++]
    if (numbers.has(task.id)) continue
    const number = group.prefix + group.index
    const nested = children.get(task.id)
    numbers.set(task.id, number)
    rows.push({ task, level: pending.length - 1, hasChildren: !!nested })
    if (nested) pending.push({ siblings: nested, index: 0, prefix: number + '.' })
  }
  return { rows, numbers }
}

/** A dotted number is a path. Never parse it as a decimal (1.10 differs from 1.1). */
export function parseTaskNumber(query: string): string | null {
  const q = query.trim().normalize('NFKC')
  if (!/^#?\d+(?:\.\d+)*$/.test(q)) return null
  return q.replace(/^#/, '').split('.').map(part => part.replace(/^0+(?=\d)/, '')).join('.')
}
