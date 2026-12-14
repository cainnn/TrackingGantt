import test from 'node:test'
import assert from 'node:assert/strict'
import { instantiateTemplate, makeProjectTemplate, TemplateError } from '../lib/projectTemplates'
import { projectSettings } from '../lib/projectSettings'
import type { SaveBaseline } from '../lib/clientSave'
import type { Task } from '../types'

function sample(): SaveBaseline {
  const settings = projectSettings(null, true)
  settings.calendar.exceptions = [{ date: '2026-03-08', working: false }]
  const tasks = ['组', '子任务', '评审', '已删除'].map((name, index): Task => ({
    id: String(index), name, task_code: String(index + 1), project_id: 'source', order_index: index,
    start_date: index === 3 ? '2026-01-01' : '2026-03-06T09:00:00', end_date: '2026-03-09T10:00:00',
    original_start_date: '2026-03-07T12:00:00', original_end_date: '2026-03-08T11:00:00',
    deadline: '2026-03-10T17:00:00', constraint_type: 'startnoearlierthan', constraint_date: '2026-03-06T08:00:00',
    duration: 60, duration_unit: 'minute', percent_done: 75, is_milestone: index === 2,
    note: '内部资料', custom_values: { old: '2026-01-01' }, assignee: '张工', status: 'started',
    parent_id: index ? '0' : null, auto_schedule: false, deleted_at: null, is_deleted: index === 3,
    created_at: '', updated_at: '',
  }))
  return { statusDate: '2026-12-01', progressMode: 'manual', planningStatus: 'stable', projectSettings: settings,
    tasks, customFields: [{ id: 'old', name: '立项日期', type: 'date' }],
    dependencies: ['2','3'].map(id => ({ id, project_id: 'source', from_task_id: '1', to_task_id: id, active: false, type: 0, lag: -120 })),
    lines: [{ id: 'marker', project_id: 'source', name: '发布', color: '#abbccc', visible: false, line_date: '2026-03-11' }] }
}
const basic = { includeNotes: false, includeValues: false }

test('templates use a saved plan allowlist with no actuals, assignments, deleted items or optional contents', () => {
  const template = makeProjectTemplate(sample(), 'minute', basic)
  assert.equal(template.granularity, 'hour')
  assert.equal(template.progressMode, 'manual')
  assert.equal(template.startDate, '2026-03-06')
  assert.equal(template.tasks.length, 3)
  assert.equal(template.tasks[2].is_milestone, true)
  assert.equal(template.tasks[0].custom_fields[0].name, '立项日期')
  assert.deepEqual(template.tasks[0].custom_values, {})
  assert.equal(template.tasks[0].note, null)
  assert.doesNotMatch(JSON.stringify(template), /"source"|project_id|assignee|内部资料|张工|已删除|percent_done|statusDate|planningStatus|created_at|2026-01-01/)
  for (const t of template.tasks) assert.deepEqual(Object.keys(t).filter(k =>
    ['status', 'baseline_end_date', 'updated_at', 'project_id', 'assignee', 'percent_done'].includes(k)), [])
  assert.deepEqual(template.dependencies, [{ from_task_id: '1', to_task_id: '2', type: 0, lag: -120, active: false }])
})

test('repeated creation remaps hierarchy and dependencies without mutating the template', () => {
  const template = makeProjectTemplate(sample(), 'hour', { ...basic, includeNotes: true })
  let n = 0
  const next = () => 'new-' + (++n)
  const first = instantiateTemplate(template, undefined, next)
  const second = instantiateTemplate(template, null, next)
  assert.equal(second.tasks[1].parent_id, second.tasks[0].id)
  assert.equal(second.dependencies[0].from_task_id, second.tasks[1].id)
  assert.equal(second.dependencies[0].to_task_id, second.tasks[2].id)
  assert.equal(first.tasks[1].note, '内部资料')
  assert.deepEqual(first.tasks[1].custom_values, {})
  assert.equal(second.tasks[0].start_date, template.tasks[0].start_date)
  assert.ok(first.tasks.every(t => second.tasks.every(v => v.id !== t.id)))
  assert.equal(template.tasks[1].parent_id, '0')
})

test('civil day offset moves anchors, constraints, deadlines and markers together across DST', () => {
  const template = makeProjectTemplate(sample(), 'hour', { ...basic, includeValues: true })
  let index = 0
  const plan = instantiateTemplate(template, '2026-03-09', () => String(++index))
  const task = plan.tasks[1]
  assert.equal(task.start_date, '2026-03-09T09:00:00')
  assert.equal(task.end_date, '2026-03-12T10:00:00')
  assert.equal(task.original_start_date, '2026-03-10T12:00:00')
  assert.equal(task.original_end_date, '2026-03-11T11:00:00')
  assert.equal(task.deadline, '2026-03-13T17:00:00')
  assert.equal(task.constraint_date, '2026-03-09T08:00:00')
  assert.equal(plan.lines[0].line_date, '2026-03-14')
  assert.equal(task.custom_values.old, '2026-01-01')
  assert.equal(task.note, null)
  assert.equal(template.settings?.calendar.exceptions[0].date, '2026-03-08')
})

test('invalid starts, out-of-range dates and incomplete links cannot silently create partial plans', () => {
  const template = makeProjectTemplate(sample(), 'day', basic)
  for (const value of ['2026-02-29', '9999-12-31', '0000-05-01', '2027-02-02T12:00:00', {}]) {
    assert.throws(() => instantiateTemplate(template, value, () => 'id'), TemplateError)
  }
  template.dependencies[0].to_task_id = 'missing'
  assert.throws(() => instantiateTemplate(template, undefined, () => 'id'), TemplateError)
  const empty = makeProjectTemplate({ tasks: [], dependencies: [], statusDate: null }, 'day', basic)
  assert.deepEqual(instantiateTemplate(empty, null, () => 'id'), { tasks: [], dependencies: [], lines: [] })
  assert.throws(() => instantiateTemplate(empty, '2027-01-01', () => 'id'), TemplateError)
})
