import { shiftWallTime, validateImportData, type ImportTask, type ParseResult } from '../importPlan'
import { scheduleUndatedRows } from '../importSchedule'
import { attributeColumnKey } from '../taskAttributeTransfer'
import { CUSTOM_FIELD_TYPES, taskCustomFields } from '../taskCustomFields'
import type { TaskCustomField } from '../../types'

export type MppField = { key: string; title: string; sample: string; detail: string; custom?: boolean }

// The parser has already resolved MS Project calendars. Keep related fields together
// so dropping a column cannot split a milestone or change a link's lag.
export function mppFields(plan: ParseResult) {
  const fields: MppField[] = []
  function add(key: string, title: string, read: (t: ImportTask) => unknown, detail = '任务字段') {
    for (const t of plan.tasks) {
      const value = read(t)
      if (value == null || value === '') continue
      const sample = typeof value === 'boolean' ? (value ? '是' : '否') : String(value)
      fields.push({ key, title, sample, detail })
      return
    }
  }
  add('name', '任务名称', t => t.name)
  add('code', '任务编码', t => t.task_code, '合并时按此匹配')
  add('parent', '任务层级', t => t.parent_task_code, '父任务编码与层级')
  add('schedule', '任务排期', t => [t.start_date, t.end_date].filter(Boolean).join(' 至 ') ||
    (t.duration != null ? t.duration + ' 分钟' : t.is_milestone ? '里程碑' : ''), '起止日期、工期与里程碑')
  if (plan.dependencies.length) {
    const d = plan.dependencies[0]
    fields.push({ key:'predecessors', title:'前置任务', sample:d.from_task_code + ' → ' + d.to_task_code,
      detail:'依赖类型、间隔与启用状态' })
  }
  add('assignee', '分配', t => t.assignee || t.assignmentNames?.join('、'), '匹配成员或虚拟资源')
  add('percent', '完成比例', t => t.percent_done == null ? null : t.percent_done + '%')
  add('note', '任务描述', t => t.note)
  add('status', '状态', t => t.status)
  add('deadline', '截止日期', t => t.deadline)
  add('auto', '自动排程', t => t.auto_schedule)
  add('constraint', '日期限制', t => [t.constraint_type,t.constraint_date].filter(Boolean).join(' '), '限制类型与日期')
  add('baseline', '基线结束', t => t.baseline_end_date)
  add('rollup', '汇总', t => t.rollup)
  add('inactive', '非激活', t => t.inactive)
  add('boundary', '项目边界', t => t.project_boundary)

  // A single export column can be backed by different field IDs on each task.
  const attributes = new Map<string, MppField>()
  for (const t of plan.tasks) for (const field of taskCustomFields(t,plan.customFields)) {
    const key = attributeColumnKey(field)
    const existing = attributes.get(key)
    const sample = t.custom_values?.[field.id] ?? ''
    if (!existing) attributes.set(key,{ key, title:field.name, sample, custom:true,
      detail:['自定义',CUSTOM_FIELD_TYPES[field.type],field.unit,field.archived && '已归档'].filter(Boolean).join(' · ') })
    else if (!existing.sample) existing.sample = sample
  }
  return fields.concat([...attributes.values()])
}

export function mppMappedKeys(fields: MppField[]) {
  return fields.flatMap(({key,custom}) => {
    if (key === 'schedule') return ['start','end','duration','milestone']
    if (key === 'constraint') return ['constraint','constraintDate']
    return custom ? 'custom' : key
  })
}

/** Project only the selected values into the preview, resource matcher and submission.
 * Never mutate the parsed file. Re-selecting a field restores its original data. */
export function selectMppFields(source: ParseResult, selected: MppField[], date: string, hourly: boolean): ParseResult {
  const keys = new Set(selected.map(f => f.key))
  const keep = (field: TaskCustomField) => keys.has(attributeColumnKey(field))
  const codes = new Map(source.tasks.map((t,i) => [t.task_code,keys.has('code') ? t.task_code : 'T-' + String(i+1).padStart(3,'0')]))
  const code = (key: string) => codes.get(key) ?? key
  const schedule = keys.has('schedule')
  const start = date + (hourly ? 'T09:00:00' : 'T00:00:00')
  const duration = hourly ? 60 : 1440
  const tasks = source.tasks.map((t): ImportTask => {
    const custom_fields = taskCustomFields(t,source.customFields).filter(keep)
    const custom_values = Object.fromEntries(custom_fields.map(f => [f.id,t.custom_values?.[f.id] ?? '']))
    return {
      task_code:code(t.task_code), name:t.name,
      parent_task_code:keys.has('parent') ? code(t.parent_task_code) : '', level:keys.has('parent') ? t.level : 1,
      start_date:schedule ? t.start_date : start, end_date:schedule ? t.end_date : shiftWallTime(start,duration),
      duration:schedule ? t.duration : duration, is_milestone:schedule && t.is_milestone,
      assignee:keys.has('assignee') ? t.assignee : null,
      assignmentNames:keys.has('assignee') ? t.assignmentNames : undefined,
      percent_done:keys.has('percent') ? t.percent_done : null,
      note:keys.has('note') ? t.note : null, status:keys.has('status') ? t.status : null,
      deadline:keys.has('deadline') ? t.deadline : null, auto_schedule:keys.has('auto') ? t.auto_schedule : true,
      constraint_type:keys.has('constraint') ? t.constraint_type : null,
      constraint_date:keys.has('constraint') ? t.constraint_date : null,
      baseline_end_date:keys.has('baseline') ? t.baseline_end_date : null,
      rollup:keys.has('rollup') && t.rollup, inactive:keys.has('inactive') && t.inactive,
      project_boundary:keys.has('boundary') ? t.project_boundary : null, custom_fields, custom_values,
    }
  })
  const dependencies = keys.has('predecessors') ? source.dependencies.map(d => ({
    ...d, from_task_code:code(d.from_task_code), to_task_code:code(d.to_task_code),
  })) : []
  const plan = { ...source, tasks, dependencies, customFields:source.customFields?.filter(keep) }
  if (!schedule && !validateImportData(tasks,dependencies).length) scheduleUndatedRows(plan)
  return plan
}
