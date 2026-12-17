import { shiftWallTime, validateImportData, wallMinutes, MAX_IMPORT_TASKS, MAX_IMPORT_LINKS } from '../importPlan'
import { scheduleUndatedRows } from '../importSchedule'
import type { ImportDep, ImportTask, ParseResult } from '../importPlan'
import type { TaskCustomField } from '../../types'
import { normalizeCustomFields, normalizeCustomValue } from '../taskCustomFields'
import type { TaskMeta, BoardStage, TaskPriority } from '../projectWorkspace'
import { restoreTaskAttributes } from '../taskAttributeTransfer'
import { CTYPE_REVERSE } from './excelImport'
import type { FileRow, ImportBook } from './importWorkbook'
import { included, parseInterval, readImportDate, readTime, splitAssignments, type ImportColumn, type StandardKey } from './importColumns'

export interface CellIssue { row: number; col: number; message: string }
export interface MappedPlan extends ParseResult {
  issues: CellIssue[]
  eligible: Set<string>
  warnings: string[]
}
export type MapSettings = {
  date: string
  hourly: boolean
  delimiter?: string
  ganttExport?: boolean
  book?: ImportBook
  manualSchedule?: boolean
}
const priorities = new Map<string, TaskPriority>([
  ['紧急','urgent'], ['最高','urgent'], ['critical','urgent'], ['urgent','urgent'], ['highest','urgent'],
  ['高','high'], ['high','high'], ['低','low'], ['low','low'], ['lowest','low'], ['最低','low'],
  ['中','normal'], ['普通','normal'], ['正常','normal'], ['中等','normal'], ['medium','normal'], ['normal','normal'],
])
const stages = new Map<string, BoardStage>([
  ['待处理','open'], ['未开始','open'], ['打开','open'], ['open','open'], ['to do','open'], ['todo','open'], ['not started','open'],
  ['进行中','in_progress'], ['处理中','in_progress'], ['in progress','in_progress'], ['in_progress','in_progress'],
  ['已完成','done'], ['完成','done'], ['done','done'], ['completed','done'], ['complete','done'],
  ['已关闭','closed'], ['关闭','closed'], ['closed','closed'],
])
const linkTypes = ['SS','SF','FS','FF']
const wbsPattern = /^[1-9]\d*(?:\.[1-9]\d*)*$/
const dateError = '请检查日期格式，例如 2026-12-09 或 2026-12-09 09:00'
const labels: Partial<Record<StandardKey, string>> = { start:'开始日期', end:'完成日期', stage:'状态', priority:'优先级', duration:'工期', startTime:'开始时间', endTime:'完成时间' }

export function mapImportRows(rows: FileRow[], columns: ImportColumn[], options: MapSettings): MappedPlan {
  const issues: CellIssue[] = [], warnings: string[] = []
  const tasks: ImportTask[] = [], dependencies: ImportDep[] = [], eligible = new Set<string>()
  const idx = new Map<StandardKey,number>(), fields: TaskCustomField[] = [], fieldIndexes: number[] = []
  const error = (row: number, col: number, message: string) => issues.push({row, col, message})
  const col = (key: StandardKey) => idx.get(key) ?? -1
  const codeRows = new Map<string,number>(), codesByWbs = new Map<string,string>(), allCodes = new Set<string>()
  const get = (row: FileRow, key: StandardKey) => row.cells[col(key)]?.trim() ?? ''
  if (rows.length === 0 || rows.length > MAX_IMPORT_TASKS) error(0,-1,'请导入 1 到 10000 条任务')
  columns.forEach((c, i) => {
    if (c.key === 'skip' || c.excluded) return
    if (c.field) { fields.push(c.field); fieldIndexes.push(i) }
    if (c.key === 'custom') return
    if (idx.has(c.key)) error(0,i,'同一字段只能映射一列')
    idx.set(c.key,i)
  })
  if (!idx.has('name')) error(0,-1,'请选择一列作为任务名称')
  for (const k of ['start','end'] as const) {
    const time = `${k}Time` as const
    if (idx.has(time) && !idx.has(k)) error(0,col(time),`请同时映射${labels[k]}`)
  }
  if (idx.has('lag') && !idx.has('predecessors')) error(0,col('lag'),'请同时映射前置任务')
  try { normalizeCustomFields(fields) } catch(e) { error(0, -1, (e as Error).message) }
  const result = { tasks, dependencies, issues, eligible, warnings, customFields: fields,
    statusDate: options.book?.statusDate, projectLines: options.book?.projectLines }
  if (issues.length) return result

  const codes = rows.map((row,i) => {
    const wbs = get(row,'wbs')
    const code = idx.has('code') ? get(row,'code') : idx.has('wbs') ? wbs : 'T-' + String(i + 1).padStart(3,'0')
    if (wbs) codesByWbs.set(wbs,code)
    codeRows.set(code,row.number)
    allCodes.add(code)
    return code
  })
  const parents = new Set<string>(), previousAtDepth: string[] = [], nextChild = new Map<string, number>()
  const plannedDays = rows.map(r => readImportDate(get(r,'start'),columns[col('start')]?.dateFormat)).filter((v): v is string => !!v).sort()
  const anchor = plannedDays[0] ?? options.date + (options.hourly ? 'T09:00:00' : 'T00:00:00')
  const defaultUnit = columns[col('duration')]?.unit ?? (options.hourly ? 'hour' : 'day')
  let implicitFS = 0
  for (const [i, row] of rows.entries()) {
    const n = row.number, code = codes[i], wbs = get(row,'wbs')
    const value = (key: StandardKey) => get(row,key)
    const problem = (key: StandardKey, message: string) => error(n, col(key) < 0 ? col('name') : col(key), message)
    const title = value('name')
    let parent = value('parent')
    let level = 1
    if (idx.has('wbs')) {
      level = wbs.split('.').length
      const parentWbs = wbs.includes('.') ? wbs.slice(0,wbs.lastIndexOf('.')) : ''
      const next = (nextChild.get(parentWbs) ?? 0) + 1
      if (!wbsPattern.test(wbs) || wbs.length > 50 || codesByWbs.get(wbs) !== code ||
          (parentWbs && (!codesByWbs.has(parentWbs) || previousAtDepth[level - 2] !== codesByWbs.get(parentWbs))) ||
          Number(wbs.split('.').at(-1)) !== next)
        problem('wbs', 'WBS 从 1 开始，层级用点分隔，不可重复、跳号或缺少上级')
      nextChild.set(parentWbs, next)
      const target = codesByWbs.get(parentWbs) ?? ''
      if (parent && parent !== target) problem('parent','父任务编码与 WBS 层级不一致')
      parent = target
    } else if (idx.has('level') && !idx.has('parent')) {
      const requested = Number(value('level'))
      if (!Number.isInteger(requested) || requested < 1 || requested > Math.min(50, previousAtDepth.length + 1)) problem('level','层级从 1 开始，不能跳级')
      else level = requested
      parent = previousAtDepth[level-2] ?? ''
    }
    if (level <= 50) { previousAtDepth.length = level - 1; previousAtDepth.push(code) }
    else problem('wbs','任务层级过深')
    if (parent) parents.add(parent)
    const summary = options.ganttExport && /^(项目|任务组|project|summary task|group|subproject)$/i.test(
      row.cells[columns.findIndex(c => included(c) && /^(类型|type)$/i.test(c.title))]?.trim() ?? '')
    for (const key of Object.keys(labels) as StandardKey[]) {
      if (!idx.has(key) || value(key) || (summary && (key === 'stage' || key === 'priority'))) continue
      problem(key, labels[key] + '不能为空，可用列设置填充空值')
    }
    const readDate = (key: 'start'|'end'|'deadline'|'constraintDate'|'baseline') => {
      if (!value(key)) return null
      let dt = readImportDate(value(key), columns[col(key)].dateFormat)
      if (!dt) { problem(key,dateError); return null }
      if (key === 'start' || key === 'end') {
        const time = `${key}Time` as const
        if (value(time)) {
          const t = readTime(value(time))
          if (!t || !t.endsWith(':00:00')) problem(time,'排期时间须为整点，例如 09:00')
          else dt = dt.slice(0,11) + t
        }
      }
      if (!dt.endsWith(':00:00')) problem(key,'排期时间须为整点，例如 09:00')
      return dt
    }
    const flag = (key: StandardKey, fallback = false) => {
      const v = value(key)
      if (!v) return fallback
      if (/^(?:是|真|1|true|yes|y|✓|里程碑|milestone|自动)$/i.test(v)) return true
      if (/^(?:否|假|0|false|no|n|手动|项目|任务组|任务|task|project|subproject|summary task|group)$/i.test(v)) return false
      problem(key, '请填写“是”或“否”')
      return fallback
    }
    let start = readDate('start'), end = readDate('end')
    const rawDuration = value('duration')
    const parsedDuration = rawDuration ? parseInterval(rawDuration, defaultUnit) : null
    if (rawDuration && (parsedDuration == null || parsedDuration % 60 || parsedDuration > 3650 * 1440)) problem('duration', '请输入非负工期，精确到整小时')
    const span = start && end ? wallMinutes(end) - wallMinutes(start) : null
    const milestone = flag('milestone', parsedDuration === 0 && !summary)
    if (milestone && ((parsedDuration ?? 0) > 0 || (span ?? 0) > 0))
      problem('milestone','里程碑的工期应为 0，开始和完成日期须相同')
    const duration = parsedDuration ?? span ?? (milestone ? 0 : options.hourly ? 60 : 1440)
    if (!summary && (parsedDuration ?? 0) === 0 && (span ?? 0) === 0) eligible.add(code)
    if (duration >= 0 && duration <= 3650 * 1440) {
      if (!start) start = end ? shiftWallTime(end, -duration) : anchor
      if (!end) end = shiftWallTime(start, duration)
    }
    const pct = value('percent').replace(/[%％]$/, '')
    const percent = value('percent') ? Number(pct) : null
    if (percent != null && (!pct || !Number.isInteger(percent) || percent < 0 || percent > 100)) problem('percent','请填写 0 到 100 的整数或百分比')
    const names = splitAssignments(value('assignee'), options.delimiter)
    if (names.some(s => s.length > 100) || names.length > 100) problem('assignee','每行最多分配 100 个资源，每个名称不超过 100 字')
    const meta: TaskMeta = {}
    if (value('stage')) {
      meta.stage = stages.get(value('stage').toLowerCase())
      if (!meta.stage) problem('stage','请选择打开、进行中、完成或关闭')
    }
    if (value('priority')) {
      meta.priority = priorities.get(value('priority').toLowerCase())
      if (!meta.priority) problem('priority','请选择紧急、高、中或低')
    }
    if (value('effort')) {
      meta.effortHours = Number(value('effort'))
      if (!Number.isFinite(meta.effortHours) || meta.effortHours < 0 || meta.effortHours > 100000) problem('effort','请输入 0 至 100000 小时')
    }
    const constraint = value('constraint')
    const task: ImportTask = {
      task_code: code, parent_task_code: parent, level, name: title, start_date: start, end_date: end,
      assignmentNames: names, assignee: names.length ? names.join('、') : null, duration, is_milestone: milestone, percent_done: percent,
      auto_schedule: flag('auto', !(options.manualSchedule ?? options.ganttExport)), note: value('note') || null,
      deadline: readDate('deadline'), constraint_date: readDate('constraintDate'),
      constraint_type: Object.hasOwn(CTYPE_REVERSE, constraint) ? CTYPE_REVERSE[constraint] : constraint || null,
      inactive: flag('inactive'), rollup: flag('rollup'), project_boundary: value('boundary') || null,
      baseline_end_date: readDate('baseline'), imported: Object.keys(meta).length ? { meta } : undefined,
    }
    const wireValues: Record<string,string> = {}
    for (const ci of fieldIndexes) {
      const c = columns[ci], f = c.field!
      let raw = row.cells[ci].trim()
      if (f.type==='money' && row.largeNumbers?.includes(ci))
        error(n,ci,'Excel 数字可能已丢失分位精度，请核对并输入原始金额，或在 Excel 中改为文本后重新导入')
      if (c.choices && Object.hasOwn(c.choices,raw)) raw = c.choices[raw]
      if (f.type === 'date' && raw) raw = readImportDate(raw,c.dateFormat)?.slice(0,10) ?? raw
      if (f.type === 'money') raw = raw.replace(/^[¥￥$]\s*/, '').replace(/^(-?\d{1,3}(?:,\d{3})+)(\.\d+)?$/, s => s.replaceAll(',', ''))
      try { wireValues[f.id] = normalizeCustomValue(raw, f) }
      catch (e) { error(n,ci,(e as Error).message) }
    }
    const binding = options.book?.bindings.get(code)
    if (fields.length || binding) {
      try {
        const selected = binding && { ...binding, fields: binding.fields.filter(f => Object.hasOwn(wireValues,binding.columns[f.id])) }
        Object.assign(task, restoreTaskAttributes(wireValues, fields, selected, !!options.book?.metadata && !options.book.bindingSheet))
      } catch(e) { error(n,fieldIndexes[0] ?? col('name'),(e as Error).message) }
    }
    tasks.push(task)
    if (!value('predecessors') || dependencies.length>MAX_IMPORT_LINKS) continue
    const list = value('predecessors').split(/[,，、;；\n]/).map(s => s.trim()).filter(Boolean)
    const offsets = value('lag').split(/[,，;；]/).map(s => s.trim())
    if (offsets.length > 1 && offsets.length !== list.length) problem('lag','间隔数量与依赖数量不一致')
    for (const [j, token] of list.entries()) {
      if (dependencies.length>MAX_IMPORT_LINKS) break
      const active = !token.startsWith('!')
      const body = token.replace(/^!/, '')
      const m = /^(.*?)\s*(SS|SF|FS|FF)\s*([+-]\s*\d+(?:\.\d+)?\s*(?:d|m|h|天|小时|分钟)?)?$/i.exec(body)
      const plainLag = !m && !allCodes.has(body) ? /^(\d+(?:\.\d+)*)([+-]\d+(?:d|m|h)?)$/i.exec(body) : null
      const source = allCodes.has(body) ? body : (m?.[1] ?? plainLag?.[1] ?? body).trim()
      const ordinal = !idx.has('code') && !idx.has('wbs') && /^[1-9]\d*$/.test(source) ? codes[Number(source)-1] : undefined
      const from = allCodes.has(source) ? source : codesByWbs.get(source) ?? ordinal ?? source
      const separate = offsets[offsets.length === 1 ? 0 : j]
      const offset = separate || m?.[3] || plainLag?.[2] || '0'
      const lag = parseInterval(offset.replace(/\s/g,''), separate ? columns[col('lag')].unit : defaultUnit, true)
      if (lag == null || lag % 60) problem(value('lag') ? 'lag' : 'predecessors', '依赖间隔须为整小时，例如 2h 或 -1d')
      if (!m) implicitFS++
      dependencies.push({from_task_code:from, to_task_code:code, type: m && !allCodes.has(body) ? linkTypes.indexOf(m[2].toUpperCase()) : 2, lag: lag ?? 0, active})
    }
  }
  for (const t of tasks) if (parents.has(t.task_code)) {
    eligible.delete(t.task_code)
    t.is_milestone=false
  }
  if (implicitFS && options.ganttExport) warnings.push(`表中有 ${implicitFS} 条依赖未标注类型，按“完成到开始”读取。未标注的间隔为 0，项目按表内日期排期。`)
  const rowsWithIssues = new Set(issues.map(issue => issue.row))
  let validation = validateImportData(tasks, dependencies)
  if (!validation.length && !issues.length && !idx.has('start') && !idx.has('end')) {
    scheduleUndatedRows(result)
    validation = validateImportData(tasks, dependencies)
    warnings.push('未选择起止日期。新任务按状态日期、工期和前置依赖排期，合并匹配的任务沿用原开始日期。')
  }
  for (const issue of validation) {
    const key = issue.type === 'invalid_code' ? (idx.has('code') ? 'code' : 'wbs')
      : issue.type === 'invalid_name' ? 'name' : issue.type === 'date_inverted' ? 'end'
      : issue.type.includes('parent') ? (idx.has('parent') ? 'parent' : 'wbs') : 'predecessors'
    if (!issue.taskCodes?.length) error(0,-1,issue.message)
    else for (const code of new Set(issue.taskCodes)) {
      const i = codeRows.get(code)
      if (i && !(rowsWithIssues.has(i) && issue.type === 'invalid_value'))
        error(i,idx.get(key) ?? col('name'),issue.message)
    }
  }
  return result
}
