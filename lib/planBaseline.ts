import type { PlanBaseline, Task } from '../types'
import { toDateTimeStr } from './clientTime'
import { scheduleMinute } from './scheduleAnalysis'

export function makePlanBaseline(version: { id: string; name: string; created_at: string; snapshot: { tasks: Task[] } }, id: string, reason: string): PlanBaseline {
  return {
    id, sourceVersionId: version.id, sourceVersionName: version.name,
    // Version timestamps are database wall-clock strings. Do not reinterpret
    // them in the browser's zone (which may differ from the API server's zone).
    sourceCreatedAt: String(version.created_at).replace(' ', 'T'), reason: reason.trim(),
    tasks: version.snapshot.tasks.filter(t => !t.is_deleted).map(t => ({
      id: t.id, name: t.name, start_date: toDateTimeStr(t.start_date), end_date: toDateTimeStr(t.end_date),
      duration: t.duration == null ? null : Number(t.duration), is_milestone: !!t.is_milestone,
    })).sort((a, b) => a.id.localeCompare(b.id)),
  }
}

/** Freeze the last persisted plan, including projects that have no versions. */
export function makeCurrentPlanBaseline(tasks: Task[], revision: string, id: string, reason: string, capturedAt: string): PlanBaseline {
  const baseline = makePlanBaseline({ id: '', name: `当前计划 · ${capturedAt.slice(0, 16).replace('T', ' ')}`,
    created_at: capturedAt, snapshot: { tasks } }, id, reason)
  return { ...baseline, sourceKind: 'current', sourceVersionId: null, sourceRevision: revision }
}

export function baselinesEqual(a?: PlanBaseline | null, b?: PlanBaseline | null) {
  const normalize = (v?: PlanBaseline | null) => v ? {
    id: v.id, sourceVersionId: v.sourceVersionId, sourceVersionName: v.sourceVersionName,
    sourceKind: v.sourceKind ?? 'version', sourceRevision: v.sourceRevision ?? null,
    sourceCreatedAt: v.sourceCreatedAt, reason: v.reason,
    tasks: [...v.tasks].sort((x, y) => x.id.localeCompare(y.id)).map(t => [t.id, t.name, toDateTimeStr(t.start_date), toDateTimeStr(t.end_date), t.duration, t.is_milestone]),
  } : null
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b))
}

export function baselineVariance(task: Task, baseline?: PlanBaseline | null) {
  const original = baseline?.tasks.find(t => t.id === task.id)
  if (!original) return null
  return taskScheduleVariance(task, original)
}

export function taskScheduleVariance(task: Pick<Task, 'start_date' | 'end_date' | 'duration'>, original: Pick<Task, 'start_date' | 'end_date' | 'duration'>) {
  const delta = (a: string | null, b: string | null) => {
    const x = scheduleMinute(a), y = scheduleMinute(b)
    return x == null || y == null ? null : x - y
  }
  return { start: delta(task.start_date, original.start_date), finish: delta(task.end_date, original.end_date),
    duration: task.duration == null || original.duration == null ? null : task.duration - original.duration }
}

export interface BaselineComparisonRow {
  id: string
  name: string
  current: Task | null
  baseline: PlanBaseline['tasks'][number] | null
  variance: ReturnType<typeof baselineVariance>
  change: 'added' | 'removed' | 'changed' | 'unchanged'
  summary: boolean
}

/** Keep removed and added tasks visible; match by immutable ID, never by name. */
export function compareBaselineTasks(tasks: Task[], baseline: PlanBaseline): BaselineComparisonRow[] {
  const current = tasks.filter(t => !t.is_deleted)
  const ids = new Set(current.map(t => t.id))
  const summaries = new Set(current.map(t => t.parent_id).filter(Boolean))
  const original = new Map(baseline.tasks.map(t => [t.id, t]))
  const rows = current.map(task => {
    const base = original.get(task.id) ?? null
    const variance = base ? taskScheduleVariance(task, base) : null
    const changed = base && (toDateTimeStr(task.start_date) !== toDateTimeStr(base.start_date)
      || toDateTimeStr(task.end_date) !== toDateTimeStr(base.end_date) || task.duration !== base.duration)
    return { id: task.id, name: task.name, current: task, baseline: base, variance,
      change: !base ? 'added' : changed ? 'changed' : 'unchanged', summary: summaries.has(task.id) } as BaselineComparisonRow
  })
  for (const base of baseline.tasks) if (!ids.has(base.id)) rows.push({ id: base.id, name: base.name, current: null,
    baseline: base, variance: null, change: 'removed', summary: false })
  return rows
}

export function formatBaselineDuration(minutes: number | null | undefined, isMinute: boolean, signed = false): string {
  if (minutes == null || !Number.isFinite(minutes)) return '—'
  const value = isMinute ? Number((minutes / 60).toFixed(3)) : Number((minutes / 1440).toFixed(3))
  return `${signed && value > 0 ? '+' : ''}${value}${isMinute ? '小时' : '天'}`
}
