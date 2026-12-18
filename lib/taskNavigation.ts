import type { Task } from '../types'
import { assignedNames, type TaskMeta } from './projectWorkspace'
import { buildTaskOutline, parseTaskNumber } from './taskOutline'

export type TaskLocation = {
  outline: string
  path: string
  assignee: string
}

// Build once, from the current user's live rows or snapshot, before applying any
// display filters. A filtered list must keep the same numbers as the chart.
export function taskLocations(tasks: readonly Task[], meta: Record<string, TaskMeta>) {
  const result = new Map<string, TaskLocation>()
  const { rows, numbers } = buildTaskOutline(tasks)
  const names: string[] = []
  for (const { task, level } of rows) {
    names.length = level
    result.set(task.id, {
      outline: numbers.get(task.id)!,
      path: names.join(' › '),
      assignee: assignedNames(task, meta[task.id]).join('、'),
    })
    names.push(task.name)
  }
  return result
}

// Plain codes (e.g. 393) remain searchable. A dotted or # prefixed number
// explicitly names a chart row, including full-width input from a Chinese IME.
export function taskSearchTerms(query: string) {
  return query.trim().split(/\s+/).filter(Boolean).map(term => {
    const normalized = term.normalize('NFKC')
    const number = /[.#]/.test(normalized) && parseTaskNumber(normalized)
    return number ? '#' + number : term.toLowerCase()
  })
}

export function matchesTaskSearch(
  task: Pick<Task, 'name' | 'task_code'>, location: TaskLocation | undefined,
  terms: readonly string[], projectName = '',
) {
  return terms.every(term => {
    if (/^#\d+(?:\.\d+)*$/.test(term)) return term === '#' + location?.outline
    return task.name.toLowerCase().includes(term) || task.task_code?.toLowerCase() === term
      || (!/^\d+$/.test(term) && !!location?.assignee.toLowerCase().includes(term))
      || (terms.length > 1 && (!!location?.path.toLowerCase().includes(term) || projectName.toLowerCase().includes(term)))
  })
}
