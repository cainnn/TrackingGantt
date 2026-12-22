import type { Dependency, Task } from '../types'
import { toDateTimeStr } from './clientTime'
import { dueAt, progressWindow } from './projectProgress'

type Dates = Pick<Task, 'start_date' | 'end_date'>
type Link = Pick<Dependency, 'from_task_id' | 'to_task_id' | 'type' | 'lag' | 'active' | 'retained_schedule'>

/** A hold belongs to this exact relationship and pair of spans. A different
 * lag, dependency type or date must go through normal scheduling again. */
function scheduleKey(link: Link, from: Dates, to: Dates) {
  return JSON.stringify([link.from_task_id, link.to_task_id, link.type ?? 2, link.lag ?? 0,
    toDateTimeStr(from.start_date), toDateTimeStr(from.end_date),
    toDateTimeStr(to.start_date), toDateTimeStr(to.end_date)])
}

export function retainedSchedule(link: Link, from?: Dates, to?: Dates) {
  return !!link.retained_schedule && link.active !== false && !!from && !!to &&
    link.retained_schedule === scheduleKey(link, from, to)
}

export function datesChanged(before: Dates, after: Dates) {
  return toDateTimeStr(before.start_date) !== toDateTimeStr(after.start_date) ||
    toDateTimeStr(before.end_date) !== toDateTimeStr(after.end_date)
}

/** A note, display name or progress report cannot justify closing a gap
 * elsewhere in an already reviewed chain. */
export function schedulingInputsChanged(before: Task, after: Task) {
  return before !== after && (before.id !== after.id || before.parent_id !== after.parent_id ||
    before.is_deleted !== after.is_deleted || !!before.inactive !== !!after.inactive ||
    before.duration !== after.duration || before.duration_unit !== after.duration_unit ||
    before.is_milestone !== after.is_milestone || before.auto_schedule !== after.auto_schedule ||
    (before.constraint_type ?? 'asap') !== (after.constraint_type ?? 'asap') ||
    toDateTimeStr(before.constraint_date) !== toDateTimeStr(after.constraint_date) ||
    before.project_boundary !== after.project_boundary || datesChanged(before, after))
}

/** Use the original finish so an extension across the cutoff still counts
 * as a correction. A single gesture must contain only corrections. A save
 * can contain several gestures, so collect only eligible rows in that case. */
export function calibrationEdits(before: Task[], edits: Task[], statusDate?: string | null, scope: 'gesture' | 'save' = 'gesture') {
  const cutoff = progressWindow(statusDate)
  if (!cutoff) return null
  const byId = new Map(before.map(t => [t.id, t]))
  const summaries = new Set(before.filter(t => !t.is_deleted).map(t => t.parent_id))
  const corrected = new Set<string>(), ancestors = new Set<string>()
  for (const task of edits) {
    const old = byId.get(task.id)
    if (!old || old.parent_id !== task.parent_id || old.is_deleted !== task.is_deleted) {
      if (scope === 'save') continue
      return null
    }
    if (old === task || summaries.has(task.id) || !datesChanged(old, task)) continue
    if (!dueAt(old.end_date, cutoff) || !task.end_date || task.inactive || task.is_deleted) {
      if (scope === 'save') continue
      return null
    }
    corrected.add(task.id)
    for (let id = task.parent_id; id && !ancestors.has(id); id = byId.get(id)?.parent_id ?? null) {
      ancestors.add(id)
    }
  }
  return corrected.size ? { corrected, ancestors } : null
}

/** Only mark outgoing links from corrected rows (including their derived
 * summaries). Incoming links, new links and directly edited targets stay live. */
export function retainSuccessorDates(before: Task[], updates: Task[], links: Dependency[], sources?: ReadonlySet<string>) {
  const tasks = new Map(before.map(t => [t.id, t]))
  const changed = new Map<string, Task>()
  for (const task of updates) {
    const old = tasks.get(task.id)
    if (old && datesChanged(old, task)) changed.set(task.id, old)
    tasks.set(task.id, task)
  }
  if (!changed.size) return links
  return links.map(link => {
    const oldFrom = changed.get(link.from_task_id)
    if (!oldFrom && !changed.has(link.to_task_id)) return link
    const from = tasks.get(link.from_task_id), to = tasks.get(link.to_task_id)
    const anchor = (link.type ?? 2) & 2 ? 'end_date' : 'start_date'
    if (!oldFrom || !from || !to || link.active === false || from.is_deleted || to.is_deleted || from.inactive || to.inactive ||
        changed.has(to.id) || (sources && !sources.has(from.id)) || !to.start_date || !to.end_date ||
        !from[anchor] || toDateTimeStr(oldFrom[anchor]) === toDateTimeStr(from[anchor])) {
      return link.retained_schedule ? { ...link, retained_schedule: null } : link
    }
    return { ...link, retained_schedule: scheduleKey(link, from, to) }
  })
}

type Plan = { tasks: Task[]; dependencies: Dependency[] }

/** Linking, unlinking or editing an interval is an explicit scheduling
 * action. Only retain dates for direct corrections on an unchanged graph. */
export function draftCalibrationLinks(before: Plan, after: Plan, directIds: string[], statusDate: string | null) {
  if (!statusDate || !after.dependencies.length || before.tasks === after.tasks || before.tasks.length !== after.tasks.length ||
      before.dependencies.length !== after.dependencies.length || before.dependencies.some((link, i) => {
        const next = after.dependencies[i]
        return link.id !== next.id || link.from_task_id !== next.from_task_id || link.to_task_id !== next.to_task_id ||
          link.type !== next.type || link.lag !== next.lag || link.active !== next.active
      })) return after.dependencies
  const calibration = calibrationEdits(before.tasks, after.tasks, statusDate)
  if (!calibration) return after.dependencies
  const direct = new Set(directIds)
  for (const id of calibration.corrected) if (!direct.has(id)) return after.dependencies
  return retainSuccessorDates(before.tasks, after.tasks, after.dependencies,
    new Set([...calibration.corrected, ...calibration.ancestors]))
}
