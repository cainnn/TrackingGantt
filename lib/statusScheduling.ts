import type { Dependency, ProgressMode, Task } from '../types'
import { MIN_PER_DAY, MIN_PER_HOUR, toDateTimeStr } from './clientTime'
import { activeScheduleTasks, scheduleMinute } from './scheduleAnalysis'
import type { StatusCheck, StatusSource } from './statusVersion'
import { moveToWork, startForFinish } from './effort'
import { spanForWork, workdayMinutes } from './workCalendar'
import type { WorkCalendar } from './projectSettings'
import { progressDate, progressWindow } from './projectProgress'

export class StatusInputError extends Error {}

export function statusCutoff(value: unknown, hourly: boolean): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:[T ]([01]\d|2[0-3]):00(?::00)?)?$/.test(value)
    || scheduleMinute(value) == null || (!hourly && value.length > 10 && value.slice(11, 13) !== '00')) {
    throw new StatusInputError(hourly ? '请选择有效的状态日期和整点' : '请选择有效的状态日期')
  }
  return toDateTimeStr(value)!
}

export function statusDateLabel(value: string | null | undefined, hourly: boolean) {
  return value ? value.slice(0, hourly ? 16 : 10).replace('T', ' ') : '—'
}

function stamp(minute: number) {
  const d = new Date(minute * 60000)
  if (!Number.isFinite(d.valueOf()) || d.getUTCFullYear() > 9999) throw new StatusInputError('预计完成日期超出允许范围')
  return d.toISOString().slice(0, 19)
}

export function forecastFinish(date: string, remaining: number, hourly: boolean, calendar?: WorkCalendar) {
  if (!Number.isSafeInteger(remaining) || remaining <= 0) throw new StatusInputError('未完成任务必须填写大于零的整数剩余工期')
  if (calendar) {
    const span = spanForWork(statusCutoff(date, hourly), remaining * (hourly ? MIN_PER_HOUR : workdayMinutes(calendar)), calendar, hourly)
    if (!span) throw new StatusInputError('预计完成日期超出允许范围')
    return span.end_date
  }
  return stamp(scheduleMinute(statusCutoff(date, hourly))! + remaining * (hourly ? MIN_PER_HOUR : MIN_PER_DAY))
}

export interface StatusDriver {
  /** Immediate predecessors that set the new minimum date, frozen with the review. */
  predecessors: string[]
  waiting: boolean
  deferred: boolean
}

function reviewMinute(date: string, hourly: boolean) {
  return progressWindow(progressDate(date, hourly))?.through ?? null
}

/** Only active finish-to-start links impose this gate. Use the whole project,
 * never the board's filtered rows. Include descendants of stale overlaps. */
export function waitingForPredecessors(tasks: Task[], dependencies: Dependency[], statusDate: string | null, hourly: boolean) {
  const blocked = new Map<string, string[]>()
  const cutoff = statusDate && reviewMinute(statusDate, hourly)
  if (typeof cutoff !== 'number') return blocked
  const active = activeScheduleTasks(tasks)
  const byId = new Map(active.map(t => [t.id, t]))
  const parents = new Set(active.map(t => t.parent_id))
  const next = new Map<string, Task[]>()
  const incomplete = new Set<string>()
  const pending: Task[] = []
  const markIncomplete = (task: Task) => {
    if (incomplete.has(task.id)) return
    incomplete.add(task.id)
    pending.push(task)
  }
  const block = (from: Task, to: Task) => {
    const names = blocked.get(to.id)
    if (!names) blocked.set(to.id, [from.name])
    else if (!names.includes(from.name)) names.push(from.name)
    markIncomplete(to)
  }
  // A summary cannot release downstream work while a child is incomplete,
  // even if the summary's own dates have not been refreshed yet.
  for (const t of active) {
    if (!t.parent_id || parents.has(t.id)) continue
    const end = scheduleMinute(t.end_date)
    if (end == null || end > cutoff) markIncomplete(t)
  }
  for (const dep of dependencies) {
    if (dep.active === false || (dep.type ?? 2) !== 2) continue
    const from = byId.get(dep.from_task_id), to = byId.get(dep.to_task_id)
    if (!from || !to || parents.has(to.id) || from.id === to.id || isParent(from.id, to, byId)) continue
    const lag = dep.lag ?? 0
    const end = scheduleMinute(from.end_date)
    if (end == null || end + lag > cutoff) {
      block(from, to)
    } else if (lag >= 0) {
      if (!next.has(from.id)) next.set(from.id, [])
      next.get(from.id)!.push(to)
    }
  }
  for (let i = 0; i < pending.length; i++) {
    const from = pending[i]
    const parent = from.parent_id && byId.get(from.parent_id)
    if (parent) markIncomplete(parent)
    for (const to of next.get(from.id) ?? []) block(from, to)
  }
  return blocked
}

function isParent(parentId: string, child: Task, byId: Map<string, Task>) {
  const seen = new Set<string>()
  let current: Task | undefined = child
  while (current?.parent_id && !seen.has(current.id)) {
    if (current.parent_id === parentId) return true
    seen.add(current.id)
    current = byId.get(current.parent_id)
  }
  return false
}

type Bound = { at: number; names: string[]; tentative: boolean }

function include(bound: Bound, at: number, name: string, tentative: boolean) {
  if (at < bound.at) return
  if (at > bound.at) {
    bound.names = []
    bound.tentative = false
    bound.at = at
  }
  bound.names.push(name)
  bound.tentative ||= tentative
}

/**
 * Resolve every predecessor before considering the successor's own answer.
 * The form and the API use this same pass. Only the form may assume a one-unit
 * lower bound for an unfinished task whose estimate is still being entered.
 */
export function scheduleStatusTasks(source: StatusSource, date: string, mode: ProgressMode,
  checks: Map<string, StatusCheck>, editing = false) {
  const { hourly } = source
  const settings = source.plan.projectSettings
  const options = { isMinute: hourly, settings, workspace: source.workspace }
  const auto = mode === 'auto'
  const unit = hourly ? MIN_PER_HOUR : MIN_PER_DAY
  const cutoff = reviewMinute(statusCutoff(date, hourly), hourly)!
  const tasks = source.plan.tasks.filter(t => !t.is_deleted).map(t => ({ ...t }))
  const parents = new Set(tasks.flatMap(t => t.parent_id ? [t.parent_id] : []))
  const drivers = new Map<string, StatusDriver>()
  const tentative = new Set<string>()
  const original = new Map(source.plan.tasks.map(t => [t.id, t]))
  const byId = new Map(tasks.map(t => [t.id, t]))
  const active = new Set(activeScheduleTasks(tasks).map(t => t.id))
  const children = new Map<string, Task[]>()
  const edges = new Map<string, string[]>()
  const incoming = new Map<string, Dependency[]>()
  const degree = new Map(tasks.map(t => [t.id, 0]))
  const link = (from: string, to: string) => {
    if (!edges.has(from)) edges.set(from, [])
    edges.get(from)!.push(to)
    degree.set(to, degree.get(to)! + 1)
  }
  const moved = (task: Task) => {
    const previous = original.get(task.id)!
    return toDateTimeStr(task.start_date) !== toDateTimeStr(previous.start_date) ||
      toDateTimeStr(task.end_date) !== toDateTimeStr(previous.end_date)
  }
  for (const t of tasks) {
    if (!t.parent_id || !byId.has(t.parent_id)) continue
    if (!children.has(t.parent_id)) children.set(t.parent_id, [])
    children.get(t.parent_id)!.push(t)
    link(t.id, t.parent_id)
  }
  for (const d of settings?.autoSchedule === false ? [] : source.plan.dependencies) {
    if (d.active === false || !active.has(d.to_task_id) || !active.has(d.from_task_id) || parents.has(d.to_task_id)) continue
    const to = byId.get(d.to_task_id)!
    if (isParent(d.from_task_id, to, byId)) continue
    if (!incoming.has(to.id)) incoming.set(to.id, [])
    incoming.get(to.id)!.push(d)
    link(d.from_task_id, to.id)
  }

  const ready = tasks.filter(t => degree.get(t.id) === 0)
  for (let i = 0; i < ready.length; i++) {
    const task = ready[i]
    const group = children.get(task.id)
    if (group?.some(moved)) {
      let start = Infinity, end = -Infinity
      for (const child of group) {
        start = Math.min(start, scheduleMinute(child.start_date) ?? Infinity)
        end = Math.max(end, scheduleMinute(child.end_date) ?? -Infinity)
        if (tentative.has(child.id)) tentative.add(task.id)
      }
      if (end >= start) Object.assign(task, { start_date: stamp(start), end_date: stamp(end), duration: end - start })
    }
    const check = checks.get(task.id)
    const start = scheduleMinute(task.start_date), end = scheduleMinute(task.end_date)
    const completed = check?.completed ?? (auto ? end != null && end <= cutoff : task.percent_done === 100)
    const begin: Bound = { at: -Infinity, names: [], tentative: false }
    const finish: Bound = { at: -Infinity, names: [], tentative: false }
    for (const d of incoming.get(task.id) ?? []) {
      const from = byId.get(d.from_task_id)!
      const before = original.get(d.from_task_id)!
      const type = d.type ?? 2
      const anchor = type & 2 ? 'end_date' : 'start_date'
      const time = scheduleMinute(from[anchor])
      const oldTime = scheduleMinute(before[anchor])
      const fs = type === 2
      if (time == null) {
        if (fs && (completed || (end != null && end <= cutoff))) {
          throw new StatusInputError('请先为前置「' + from.name + '」设置完成日期，再核对「' + task.name + '」。')
        }
        continue
      }
      const required = time + (d.lag ?? 0)
      if (!auto) {
        // Actual work must be reconciled explicitly, never silently erased.
        if (fs && required > cutoff && (completed || (check?.percent ?? task.percent_done ?? 0) > 0)) {
          throw new StatusInputError('「' + task.name + '」需等待前置「' + from.name + '」完成并满足间隔。请核对填报进度、前置关系和日期。')
        }
        if (task.auto_schedule === false || completed) continue
      }
      // In auto tracking a finish-to-start link is a lower bound, even if
      // the original plan had an overlap or the board still says "done".
      if (!(auto && fs) && (task.auto_schedule === false || (oldTime != null && time <= oldTime))) continue
      include(type & 1 ? finish : begin, required, from.name, tentative.has(from.id))
    }

    let startAfter = start, finishAfter = end
    if (start != null && end != null) {
      const pushStart = begin.at - start, pushFinish = finish.at - end
      const delta = Math.max(0, pushStart, pushFinish)
      startAfter = start + delta
      finishAfter = end + delta
      if (delta && settings) {
        const nextStart = pushFinish > pushStart ? startForFinish(task, stamp(finish.at), options) : stamp(startAfter)
        const span = nextStart && moveToWork(task, stamp(Math.max(scheduleMinute(nextStart)!, begin.at)), options)
        if (!span) throw new StatusInputError('「' + task.name + '」无法按工作日历顺延，请核对工作时段、资源工作日和每日容量。')
        startAfter = scheduleMinute(span.start_date)!
        finishAfter = scheduleMinute(span.end_date)!
      }
      const deferred = auto && end <= cutoff && finishAfter > cutoff
      const waiting = begin.at > cutoff
      // A second review on the same date still needs to show what is
      // blocking a task, even when its dates are already correctly aligned.
      if (auto && (delta > 0 || waiting || (finish.at > cutoff && completed))) {
        const bounds = !delta ? [waiting ? begin : finish]
          : [begin, finish].filter(b => b.at - (b === begin ? start : end) === delta)
        const predecessors = [...new Set(bounds.flatMap(b => b.names))]
        drivers.set(task.id, { predecessors, waiting, deferred })
        if (bounds.some(b => b.tentative)) tentative.add(task.id)
        if (deferred && check?.completed && !editing) {
          throw new StatusInputError('「' + task.name + '」受前置「' + predecessors.join('、') + '」影响，已顺延到状态日期之后，不能确认完成。')
        }
      }
    } else if (begin.at > cutoff && (completed || (end != null && end <= cutoff))) {
      throw new StatusInputError('「' + task.name + '」需等待前置「' + begin.names.join('、') + '」，请先补齐任务起止日期。')
    }

    if (check && !auto) task.percent_done = check.completed ? 100 : check.percent!
    if (check && !check.completed && !(editing && drivers.get(task.id)?.deferred)) {
      let remaining = check.remaining!
      if (editing && (!Number.isSafeInteger(remaining) || remaining < 1)) {
        remaining = 1
        tentative.add(task.id)
      }
      const estimate = scheduleMinute(forecastFinish(date, remaining, hourly, settings?.calendar))!
      // A delayed start carries only the estimated work into the new window.
      if (task.is_milestone) {
        startAfter = finishAfter = Math.max(estimate, begin.at, finish.at)
      } else {
        startAfter = Math.max(start ?? scheduleMinute(date)!, begin.at)
        const forecast = settings ? spanForWork(stamp(startAfter), remaining * (hourly ? 60 : workdayMinutes(settings.calendar)), settings.calendar, hourly) : null
        finishAfter = Math.max(estimate, forecast ? scheduleMinute(forecast.end_date)! : startAfter + remaining * unit, finish.at)
      }
    }
    if (startAfter != null && finishAfter != null && (startAfter !== start || finishAfter !== end)) {
      Object.assign(task, { start_date: stamp(startAfter), end_date: stamp(finishAfter), duration: finishAfter - startAfter })
    }
    for (const id of edges.get(task.id) ?? []) {
      degree.set(id, degree.get(id)! - 1)
      if (!degree.get(id)) ready.push(byId.get(id)!)
    }
  }
  if (ready.length < tasks.length && tasks.some(t => degree.get(t.id) && (checks.has(t.id) ||
      (incoming.get(t.id) ?? []).some(d => moved(byId.get(d.from_task_id)!)) || children.get(t.id)?.some(moved)))) {
    throw new StatusInputError('核对涉及循环依赖，请先在甘特图中处理相关依赖')
  }
  return { tasks, byId, drivers, tentative, active, parents }
}
