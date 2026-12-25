import type { Dependency, Task } from '../types'
import { hasHourBoundary } from './projectPrecision'

/** A sub-day offset can propagate through successors and summary finish dates. */
export function subdayDependencyTasks(
  tasks: (Pick<Task, 'id' | 'parent_id' | 'auto_schedule' | 'is_deleted' | 'inactive'> &
    Partial<Pick<Task,'start_date'|'end_date'>>)[],
  dependencies: Pick<Dependency, 'from_task_id' | 'to_task_id' | 'active' | 'lag'>[],
): Set<string> {
  const precise = new Set<string>()
  const queue = tasks.filter(t => !t.is_deleted && hasHourBoundary(t)).map(t => t.id)
  if (!queue.length && !dependencies.some(d => d.active !== false && (d.lag ?? 0) % 1440 !== 0)) return precise
  const byId = new Map(tasks.filter(t => !t.is_deleted && !t.inactive).map(t => [t.id, t]))
  const successors = new Map<string, string[]>()
  for (const d of dependencies) {
    const target = byId.get(d.to_task_id)
    if (d.active === false || !byId.has(d.from_task_id) || !target || target.auto_schedule === false) continue
    if ((d.lag ?? 0) % 1440 !== 0) queue.push(target.id)
    const ids = successors.get(d.from_task_id)
    if (ids) ids.push(target.id)
    else successors.set(d.from_task_id, [target.id])
  }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (precise.has(id)) continue
    precise.add(id)
    const parent = byId.get(id)?.parent_id
    if (parent && byId.has(parent)) queue.push(parent)
    for (const next of successors.get(id) ?? []) queue.push(next)
  }
  return precise
}
