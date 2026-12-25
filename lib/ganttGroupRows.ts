import type { Task } from '../types'

interface GroupRow {
  task: Pick<Task, 'id' | 'is_milestone'>
  level: number
  expanded: boolean
  hasChildren: boolean
}

interface Slot<T> {
  kind: 'task' | 'add'
  row: T
  /** Index into real rows (the owning summary for an add slot). */
  taskIndex: number
  /** Vertical position shared by the grid and the timeline. */
  index: number
}

/** Close each expanded branch after its last visible descendant, inside out.
 * Keep controls out of task numbering, selection, copy/paste and persistence. */
export function ganttRowLayout<T extends GroupRow>(rows: T[], editable: boolean, editingParent?: string) {
  const slots: Slot<T>[] = []
  const taskPositions: Record<string, number> = Object.create(null)
  const addPositions = new Map<string, number>()
  const open: number[] = []
  function closeGroups(level: number) {
    while (open.length && rows[open[open.length - 1]].level >= level) {
      const taskIndex = open.pop()!
      const row = rows[taskIndex]
      addPositions.set(row.task.id, slots.length)
      slots.push({ kind: 'add', row, taskIndex, index: slots.length })
    }
  }
  rows.forEach((row, taskIndex) => {
    closeGroups(row.level)
    taskPositions[row.task.id] = slots.length
    slots.push({ kind: 'task', row, taskIndex, index: slots.length })
    // Keep an unfinished entry mounted when hiding the other add buttons.
    if ((editable || row.task.id === editingParent) && row.expanded && row.hasChildren && !row.task.is_milestone
      && rows[taskIndex + 1]?.level > row.level) open.push(taskIndex)
  })
  closeGroups(0)
  return { slots, taskPositions, addPositions }
}

/** The boundary above an add row is inside the group. A preceding add row
 * represents its entire branch, so its owner is the last direct child. */
export function ganttDropTarget<T extends GroupRow['task']>(slots: Slot<{ task: T;hasChildren:boolean }>[], pointer: number | null) {
  if (pointer === null || pointer < 0 || pointer > slots.length) return null
  // The center band of a group is a drop zone even when it is collapsed.
  const hovered=slots[Math.floor(pointer)]
  if(hovered?.kind==='task' && hovered.row.hasChildren && !hovered.row.task.is_milestone && Math.abs(pointer%1-.5)<=.22)
    return {target:hovered.row.task,position:'inside' as const}
  const index=Math.round(pointer)
  const next = slots[index]
  if (next?.kind === 'task') return { target: next.row.task, position: 'before' as const }
  const previous = slots[index - 1]
  return previous ? { target: previous.row.task, position: 'after' as const } : null
}

export function nextChildOrder(tasks: Pick<Task, 'parent_id' | 'order_index' | 'is_deleted'>[], parentId: string | null) {
  return tasks.reduce((order, task) => task.parent_id === parentId && !task.is_deleted
    ? Math.max(order, task.order_index + 1) : order, 0)
}
