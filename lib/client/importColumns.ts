import { isCalendarDate } from '../taskDateFilter'
import type { TaskCustomField } from '../../types'
import { uuid } from '../uuid'
import { excelCustomColumns, suggestExcelAttribute } from './excelCustomFields'
import { excelSerial } from './excelImport'
import type { ImportBook, FileRow } from './importWorkbook'

export const FIELD_LABELS = {
  wbs: 'WBS 编号', name: '任务名称', start: '开始日期', startTime: '开始时间', end: '完成日期', endTime: '完成时间',
  duration: '工期', percent: '完成比例', note: '任务描述', assignee: '分配', stage: '状态', priority: '优先级',
  effort: '预计工时', log: '时间记录', budget: '预算', actual: '实际成本', deadline: '截止日期',
  code: '任务编码', parent: '父任务编码', level: '层级', predecessors: '前置任务', lag: '依赖间隔',
  milestone: '里程碑', auto: '自动排程', constraint: '限制类型', constraintDate: '限制日期', rollup: '汇总',
  inactive: '非激活', boundary: '项目边界', baseline: '基线结束',
}
export type StandardKey = keyof typeof FIELD_LABELS
export type ColumnKey = StandardKey | 'skip' | 'custom'
export type DateFormat = 'auto' | 'ymd' | 'dmy' | 'mdy'
export type ImportColumn = {
  title: string
  key: ColumnKey
  // Keep the matched field, units and value translations when temporarily unchecked.
  excluded?: boolean
  dateFormat: DateFormat
  unit: 'day' | 'hour' | 'minute'
  field?: TaskCustomField
  // Original value -> matching choice for single-select attributes.
  choices?: Record<string, string>
}

const aliases: Record<StandardKey, string> = {
  wbs:'wbs|wbs编号|wbs编码|wbsnumber|wbsno|wbs#|大纲编号|大纲数字|工作分解结构',
  name:'任务名称|任务名称/标题|名称|标题|任务名|任务|工作内容|项目任务|name|taskname|taskname/title|tasktitle|task|title|summary|issue',
  start:'开始|开始日期|计划开始日期|计划开始|计划开始时间|start|startdate|startdatetime|plannedstartdate|plannedstart|startdateandtime',
  startTime:'开始时间|开始时刻|starttime',
  end:'完成|结束|完成日期|结束日期|计划完成|计划结束|计划完成时间|计划结束时间|计划完成日期|计划结束日期|finish|end|finishdate|enddate|plannedenddate|plannedend|enddatetime|enddateandtime',
  endTime:'结束时间|完成时间|完成时刻|endtime|finishtime',
  duration:'工期|持续时间|持续时间小时|天数|工期天|工期小时|duration|durationhours|durationdays',
  percent:'完成度|已完成|完成比例|完成百分比|完成率|进度|进度%|进度百分比|progress|progress%|%complete|percentcomplete|completion',
  note:'备注|任务说明|说明|任务描述|描述|注释|note|notes|description|taskdescription|comment',
  assignee:'分配|分配给|已分配|人员|人员分配|负责人|责任人|资源|资源名称|执行人|assigned|assignedto|assignee|assignees|resource|resourcenames|resources',
  stage:'状态|任务状态|status|taskstatus|stage',
  priority:'优先级|优先度|priority',
  effort:'预估工时|估计工时|预计小时数|预计工时|工作量|effort|estimation|estimationhours|estimate|estimatedhours',
  log:'时间日志|时间记录|实际工时|工时记录|timelog|timelogged|timespent',
  budget:'预算|预算成本|budget',
  actual:'实际成本|实际费用|actualcost|actualcosts',
  deadline:'截止日期|截止时间|最后期限|deadline|duedate',
  code:'任务编码|任务编号|编号|id|taskid|taskcode|code|issuekey|key',
  parent:'父任务编码|父任务编号|父任务|父级编号|parent|parentcode|parentid|parenttaskcode|parenttaskid',
  level:'层级|级别|大纲级别|level|outlinelevel',
  predecessors:'前置任务|前置依赖|前置|依赖|依赖关系|predecessors|predecessor|dependencies|dependson',
  lag:'依赖间隔|延迟|滞后|lag',
  milestone:'里程碑|是否里程碑|milestone|ismilestone',
  auto:'自动排程|自动调度|autoschedule|autoscheduled',
  constraint:'限制类型|约束类型|constrainttype',
  constraintDate:'限制日期|约束日期|constraintdate',
  rollup:'汇总|rollup', inactive:'非激活|停用|inactive', boundary:'项目边界|projectboundary', baseline:'基线结束|baselinefinish',
}

const standardKeys = new Map(Object.entries(aliases).flatMap(([key, names]) =>
  names.split('|').map(v => [v, key as StandardKey] as const)))

function matchKey(title: string): ColumnKey {
  const clean = title.toLowerCase().replace(/[\s_.-]/g,'').replace(/[（(](?:天|日|小时|时|分钟|days?|hours?|minutes?|h|d|mins?|usd|cny|元|¥|\$)[）)]$/,'')
    .replace(/[,，](usd|cny|元|¥|\$)$/, '').replace(/[（(]([%％])[）)]$/,'%')
  return standardKeys.get(clean) ?? 'skip'
}

export function setImportKey(column: ImportColumn, key: ColumnKey, field?: TaskCustomField): ImportColumn {
  const type = key === 'budget' || key === 'actual' ? 'money' : key === 'log' ? 'number' : undefined
  if (type) {
    const unit = key === 'log' ? (/分钟|min/i.test(column.title) ? '分钟' : '小时') : column.title.match(/(?:[，,(（]\s*)(USD|CNY|元|¥|\$)/i)?.[1]
    field = { name: FIELD_LABELS[key as StandardKey], type, id: uuid(), unit }
  }
  return { ...column, key, field, choices: undefined, excluded: false }
}

export function included(column: ImportColumn) {
  return column.key !== 'skip' && !column.excluded
}

export function columnLabel(column: ImportColumn) {
  if (column.key === 'skip') return '不导入'
  if (column.key === 'custom') return column.field?.name ?? '自定义字段'
  return FIELD_LABELS[column.key]
}

export function changeImportColumn(columns: ImportColumn[], index: number, next: ImportColumn) {
  const updated = columns.slice()
  updated[index] = next
  // A time or lag column cannot be imported without its corresponding date or link.
  const requiredBy = { start:'startTime', end:'endTime', predecessors:'lag' } as const
  for (const [base, extra] of Object.entries(requiredBy)) {
    if (columns[index].key === base && included(columns[index]) &&
        !updated.some(c => c.key === base && included(c))) {
      return updated.map(c => c.key === extra ? { ...c, excluded: true } : c)
    }
    if (next.key === extra && included(next) && !updated.some(c => c.key === base && included(c))) {
      const match = updated.findIndex(c => c.key === base)
      if (match !== -1) updated[match] = { ...updated[match], excluded: false }
    }
  }
  return updated
}

export function dateColumn(c: ImportColumn) {
  return ['start', 'end', 'deadline', 'constraintDate', 'baseline'].includes(c.key) || c.field?.type === 'date'
}

export function inferColumns(headers: string[], rows: FileRow[], book: ImportBook, existing: TaskCustomField[] = []) {
  const native = headers.includes('任务编码') && headers.includes('任务名称')
  // Code and name headers alone do not make every unfamiliar column an attribute.
  // Keep declared export fields and explicit 属性： columns. Let users opt into other columns.
  const declared = new Set(book.metadataColumns.map(row => row.列名))
  const explicit = headers.filter(title => declared.has(title) || /^属性[:：]/.test(title))
  const nativeFields = native ? excelCustomColumns([...new Set(explicit)], book.metadataColumns, existing) : []
  const withoutHeaders = headers.every(t => /^列 [A-Z]+$/.test(t))
  return headers.map((title, i) => {
    let key = withoutHeaders && !i ? 'name' : matchKey(title) as ColumnKey
    if (/^(类型|type)$/i.test(title) && headers.some(h => /^MSP (ID|UID)$/i.test(h))) key = 'milestone'
    const {label,possibleName} = suggestExcelAttribute(title)
    const field = nativeFields.find(c => c.header === title)?.field ??
      existing.find(f => !f.archived && (f.name === label || f.name === possibleName))
    if (field && (key === 'skip' || declared.has(title))) key = 'custom'
    // The original worksheet exports a derived planning status, not a Board column.
    if (native && key === 'stage' && headers.includes('项目边界')) key = 'skip'
    const examples = rows.slice(0, 100).map(r => r.cells[i]?.trim()).filter(Boolean)
    if ((key === 'startTime' || key === 'endTime') && examples.some(v => /\d{4}[-/年.]/.test(v)))
      key = key === 'startTime' ? 'start' : 'end'
    let dateFormat: DateFormat = 'auto'
    for (const s of examples) {
      const parts = s.match(/^(\d{1,2})[./-](\d{1,2})[./-]\d{4}/)
      if (!parts) continue
      if (+parts[1] > 12) { dateFormat = 'dmy'; break }
      if (+parts[2] > 12) { dateFormat = 'mdy'; break }
    }
    // The native export uses the duration column's unit for its plain 延迟 header.
    const unitTitle = /^(延迟|依赖间隔|lag)$/i.test(title) ? headers.find(h=>matchKey(h)==='duration') ?? title : title
    const unit = /分钟|min/i.test(unitTitle) ? 'minute' : /小时|时长|hours?|[（(]h[)）]/i.test(unitTitle) ? 'hour' : 'day'
    return setImportKey({ key, title, dateFormat, unit }, key, key === 'custom' ? field : undefined)
  })
}

export function readTime(text: string): string | null {
  if (/^0?\.\d+$/.test(text)) text = excelSerial(Number(text)) ?? ''
  const match = /^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*(am|pm)?$/i.exec(text)
  if (!match || +match[1] > 23 || +(match[2] ?? 0) > 59 || +(match[3] ?? 0) > 59) return null
  let hour = +match[1]
  if (match[4]) {
    if (hour > 12 || hour < 1) return null
    hour = hour % 12 + (match[4].toLowerCase() === 'pm' ? 12 : 0)
  }
  return String(hour).padStart(2, '0') + ':' + (match[2] ?? '00') + ':' + (match[3] ?? '00')
}

export function readImportDate(text: string, format: DateFormat = 'auto'): string | null {
  const s = text.trim().replace(/[年月]/g, '-').replace(/日/, '')
  if (/^\d{5}(?:\.\d+)?$/.test(s)) return excelSerial(+s)
  const m = /^(\d{1,4})[-./](\d{1,2})[-./](\d{1,4})(?:[ T](.+))?$/.exec(s)
  if (!m) return null
  const order = m[1].length === 4 ? 'ymd' : format === 'auto' ? (+m[2] > 12 ? 'mdy' : 'dmy') : format
  const [y, month, day] = order === 'ymd' ? [m[1],m[2],m[3]] : order === 'dmy' ? [m[3],m[2],m[1]] : [m[3],m[1],m[2]]
  const date = [y.length === 2 ? '20' + y : y, month.padStart(2,'0'), day.padStart(2,'0')].join('-')
  const time = readTime(m[4] ?? '00:00')
  return isCalendarDate(date) && time ? date + 'T' + time : null
}

export function parseInterval(input: string, unit: ImportColumn['unit'], signed = false): number | null {
  const m = /^([+-]?\d+(?:\.\d+)?)\s*(d|days?|天|日|h|hours?|时|小时|m|min(?:ute)?s?|分钟)?$/i.exec(input.trim())
  if (!m || !signed && +m[1] < 0) return null
  const u = m[2] || unit
  const n = +m[1] * (/^(?:d|天|日)/i.test(u) ? 1440 : /^(?:h|时|小时)/i.test(u) ? 60 : 1)
  return Math.abs(n - Math.round(n)) < 1e-6 && Number.isSafeInteger(Math.round(n)) ? Math.round(n) : null
}
export function splitAssignments(text: string | null, delimiter?: string) {
  if (!text?.trim()) return []
  const pieces = delimiter === '' ? [text] : text.split(delimiter ?? /[,，、;；\n]/)
  return [...new Set(pieces.map(v => v.trim()).filter(v => v && !/^(?:未分配|unassigned|not assigned)$/i.test(v)))]
}
