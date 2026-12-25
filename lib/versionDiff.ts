import { DURATION_STEPS, durationSettings, type ProjectSettings } from './projectSettings'
import { hasHourBoundary, hasHourTime } from './projectPrecision'
import { durationValue } from './workCalendar'
import type { TaskCustomField, TaskCustomValues } from '../types'
import { CUSTOM_FIELD_TYPES, formatCustomValue, customFieldsEqual, taskCustomFields } from './taskCustomFields'

export interface SnapshotTask {
  id: string
  task_code: string
  name: string
  start_date: string | null
  end_date: string | null
  duration: number | null
  assignee: string | null
  percent_done: number
  is_milestone: boolean
  auto_schedule?: boolean | null
  constraint_type?: string | null
  constraint_date?: string | null
  deadline?: string | null
  inactive?: boolean
  rollup?: boolean
  project_boundary?: string | null
  note?: string | null
  custom_fields?: TaskCustomField[]
  custom_values?: TaskCustomValues
  parent_id: string | null
  order_index?: number | null
}

export interface DiffItem {
  task_id?: string
  task_code: string
  task_name: string
  type: 'added' | 'removed' | 'changed'
  changes?: { field: string; old: string; new: string }[]
  reason?: string
}

export interface DiffOptions {
  previousSettings?: ProjectSettings | null
  settings?: ProjectSettings | null
  progressMode?: import('../types').ProgressMode
  isMinute?: boolean
  customFields?: TaskCustomField[]
}

const FIELD_LABELS: Record<string, string> = {
  task_code: '编号', name: '任务名称', start_date: '开始日期', end_date: '结束日期',
  percent_done: '完成比例', duration: '工期', assignee: '责任人',
  is_milestone: '里程碑', auto_schedule: '任务类型', parent_id: '父任务', order_index: '顺序',
  note: '备注', constraint_type: '限制类型', constraint_date: '限制日期', deadline: '截止日期', inactive: '停用状态', rollup: '汇总显示', project_boundary: '项目边界',
}

function normalizeDateTime(val: unknown): string {
  if (val === null || val === undefined) return ''
  const s = String(val)
  // 分钟级：归一化为 'YYYY-MM-DD HH:mm'（避免同日不同时间被误判为无变更）
  if (s.includes('T') || s.includes(' ')) {
    const d = new Date(s)
    if (!isNaN(d.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
             `${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
    if (m) return `${m[1]} ${m[2]}`
    return s.split(/[T ]/)[0]
  }
  return s
}

function normalizeDayDate(val: unknown): string {
  const normalized = normalizeDateTime(val)
  return normalized ? normalized.slice(0, 10) : ''
}

function normalizeDayDuration(val: unknown): string {
  if (val === null || val === undefined || val === '') return ''
  const n = Number(val)
  if (!Number.isFinite(n)) return String(val)
  const days = Math.abs(n) >= 1440 ? Math.round(n / 1440) : Math.round(n)
  return String(days)
}

function normalizeField(field: string, val: unknown, opts: DiffOptions): { compare: string; display: string } {
  if (field === 'note') {
    const text = val == null ? '' : String(val)
    return { compare: text, display: text }
  }
  if (field === 'auto_schedule') {
    const isAuto = val !== false
    const label = isAuto ? '自动' : '手动'
    return { compare: label, display: label }
  }

  if (!opts.isMinute) {
    if (['start_date', 'end_date', 'constraint_date', 'deadline'].includes(field)) {
      const day = normalizeDayDate(val)
      return { compare: day, display: day }
    }
    if (field === 'duration') {
      const days = normalizeDayDuration(val)
      return { compare: days, display: days ? `${days}天` : '' }
    }
  }

  const normalized = normalizeDateTime(val)
  return { compare: normalized, display: normalized }
}

export function diffSnapshots(oldTasks: SnapshotTask[], newTasks: SnapshotTask[], opts: DiffOptions = {}): DiffItem[] {
  const oldMap = new Map(oldTasks.map(t => [t.id, t]))
  const newMap = new Map(newTasks.map(t => [t.id, t]))
  const oldById = new Map(oldTasks.map(t => [t.id, t]))
  const newById = new Map(newTasks.map(t => [t.id, t]))
  const parentName = (id: string | null, preferred: Map<string, SnapshotTask>, fallback: Map<string, SnapshotTask>) =>
    id ? (preferred.get(id) ?? fallback.get(id))?.name ?? '(未找到父任务)' : '顶级任务'
  const result: DiffItem[] = []

  for (const [code, t] of newMap) {
    if (!oldMap.has(code)) {
      result.push({ task_id: t.id, task_code: t.task_code, task_name: t.name, type: 'added' })
    }
  }

  for (const [code, t] of oldMap) {
    if (!newMap.has(code)) {
      result.push({ task_id: t.id, task_code: t.task_code, task_name: t.name, type: 'removed' })
    }
  }

  const compareFields = ['task_code', 'name', 'start_date', 'end_date', 'duration', 'assignee', 'is_milestone', 'auto_schedule', 'order_index', 'note', 'constraint_type', 'constraint_date', 'deadline', 'inactive', 'rollup', 'project_boundary']
  if (opts.progressMode === 'manual') compareFields.push('percent_done')
  for (const [code, newT] of newMap) {
    const oldT = oldMap.get(code)
    if (!oldT) continue

    const changes: { field: string; old: string; new: string }[] = []
    if ((oldT.parent_id ?? null) !== (newT.parent_id ?? null)) {
      changes.push({ field: '父任务',
        old: parentName(oldT.parent_id, oldById, newById),
        new: parentName(newT.parent_id, newById, oldById),
      })
    }
    const precision = hasHourBoundary(oldT) || hasHourBoundary(newT) ? {...opts,isMinute:true} : opts
    for (const f of compareFields) {
      const timedLimit = (f === 'constraint_date' || f === 'deadline') && (hasHourTime(oldT[f]) || hasHourTime(newT[f]))
      const options = timedLimit ? {...opts,isMinute:true}
        : f === 'start_date' || f === 'end_date' || f === 'duration' ? precision : opts
      const ov = normalizeField(f, (oldT as unknown as Record<string, unknown>)[f], options)
      const nv = normalizeField(f, (newT as unknown as Record<string, unknown>)[f], options)
      if (f === 'duration') {
        // A unit change alone is a project change. When dates move, show working
        // time on each calendar, even if the stored elapsed minutes are equal.
        const equalDate = (key: 'start_date' | 'end_date') =>
          normalizeField(key, oldT[key], precision).compare === normalizeField(key, newT[key], precision).compare
        if (ov.compare === nv.compare && ((!opts.previousSettings && !opts.settings) || (equalDate('start_date') && equalDate('end_date')))) continue
        const display = (t: SnapshotTask, profile?: ProjectSettings | null) => {
          const settings = durationSettings(profile)
          const value = durationValue(t, settings)
          return value ? value + DURATION_STEPS[settings.durationStep] : '(空)'
        }
        const previous = display(oldT, opts.previousSettings), next = display(newT, opts.settings)
        if (previous !== next) changes.push({ field: FIELD_LABELS[f], old: previous, new: next })
        continue
      }
      if (ov.compare !== nv.compare) {
        changes.push({
          field: FIELD_LABELS[f] ?? f,
          old: ov.display || '(空)',
          new: nv.display || '(空)',
        })
      }
    }
    const oldFields = taskCustomFields(oldT, opts.customFields), newFields = taskCustomFields(newT, opts.customFields)
    if ((Array.isArray(oldT.custom_fields) || Array.isArray(newT.custom_fields)) && !customFieldsEqual(oldFields, newFields)) {
      const describe = (fields: TaskCustomField[]) => fields.map(f => `${f.name}（${CUSTOM_FIELD_TYPES[f.type]}${f.unit ? '，' + f.unit : ''}${f.archived ? '，已停用' : ''}）`).join('、') || '(无)'
      changes.push({ field: '任务属性配置', old: describe(oldFields), new: describe(newFields) })
    }
    for (const id of new Set([...Object.keys(oldT.custom_values ?? {}), ...Object.keys(newT.custom_values ?? {})])) {
      const old = oldT.custom_values?.[id] ?? '', next = newT.custom_values?.[id] ?? ''
      if (old === next) continue
      const field = newFields.find(f => f.id === id) ?? oldFields.find(f => f.id === id)
      changes.push({ field: `属性：${field?.name ?? id}`, old: formatCustomValue(old, field) || '(空)', new: formatCustomValue(next, field) || '(空)' })
    }
    if (changes.length > 0) {
      result.push({ task_id: newT.id, task_code: newT.task_code, task_name: newT.name, type: 'changed', changes })
    }
  }

  const order = { added: 0, changed: 1, removed: 2 }
  result.sort((a, b) => order[a.type] - order[b.type] || a.task_code.localeCompare(b.task_code, undefined, { numeric: true }))
  return result
}
