import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task, Dependency } from '../types'
import { prepareGanttExport, projectFilePayload, type GanttExportSource } from '../lib/ganttExport'

function fixture(): GanttExportSource {
  const task = (id: string, index: number, parent_id: string | null = null): Task => ({
    id, order_index: index, parent_id, name: id, project_id: 'project', task_code: 'T' + index, assignee: '施工组',
    start_date: '2026-12-15T09:00:00', end_date: '2026-12-15T11:00:00', duration: 120, duration_unit: 'hour',
    percent_done: 20, note: null, is_milestone: false, is_deleted: false, deleted_at: null, created_at: '', updated_at: '',
  })
  const dependency = (from: string, to: string): Dependency => ({
    id: from + '-' + to, project_id: 'project', from_task_id: from, to_task_id: to, type: 2, lag: 60, active: false,
  })
  return {
    name: '施工计划', mode: 'manual', hourly: true, date: '2026-12-15T10:00:00', lines: [], start: null, end: null,
    tasks: [task('group', 1), task('first', 2, 'group'), { ...task('second', 3, 'group'), percent_done: 80 },
      task('handover', 4), { ...task('deleted', 5), is_deleted: true }],
    chartRows: ['handover', 'group', 'first'],
    dependencies: [dependency('first','handover'), dependency('first','second'), dependency('first','deleted')],
  }
}

test('chart export respects sorting and collapsed rows, preserving full group progress without changing drafts', () => {
  const source = fixture()
  const before = structuredClone(source)
  const chart = prepareGanttExport(source, 'chart')
  assert.deepEqual(chart.tasks.map(t => [t.id, t.order_index, t.percent_done, t.parent_id]), [
    ['handover',0,20,null], ['group',1,50,null], ['first',2,20,'group'],
  ])
  assert.deepEqual(chart.dependencies, source.dependencies.slice(0,1))
  const all = prepareGanttExport(source, 'all')
  assert.deepEqual([...chart.taskNumbers], [['group','1'],['first','1.1'],['second','1.2'],['handover','2']])
  assert.deepEqual(chart.taskNumbers, all.taskNumbers)
  assert.deepEqual(chart.tasks.map(t => t.task_code), ['T4','T1','T2'])
  assert.deepEqual(all.tasks.map(t => t.id), ['group','first','second','handover'])
  assert.deepEqual(all.dependencies, source.dependencies.slice(0,2))
  assert.deepEqual(source, before)
})

test('folded groups keep their type and weighted progress without including their hidden tasks', () => {
  const source = { ...fixture(), chartRows: ['group', 'handover'] }
  const chart = prepareGanttExport(source, 'chart')
  assert.deepEqual([...chart.summaryIds], ['group'])
  assert.deepEqual(chart.tasks.map(t => [t.id, t.percent_done]), [['group',50],['handover',20]])
  assert.deepEqual(chart.dependencies, [])
  source.chartRows = ['first']
  assert.equal(prepareGanttExport(source, 'chart').summaryIds.size, 0)
})

test('export distinguishes day and hour cutoffs and respects frozen version percentages', () => {
  const source = { ...fixture(), mode: 'auto' as const }
  assert.equal(prepareGanttExport(source, 'chart').tasks[0].percent_done, 50)
  assert.equal(prepareGanttExport({ ...source, hourly: false }, 'all').tasks[0].percent_done, 100)
  source.frozenProgress = [{ taskId:'group', percent:38 }, { taskId:'first', percent:11 }]
  assert.deepEqual(prepareGanttExport(source, 'chart').tasks.map(t => t.percent_done), [50,38,11])
})

test('an unfinished predecessor keeps an overdue leaf and its group open even if the predecessor is filtered out', () => {
  const source = fixture()
  source.mode = 'auto'
  source.date = '2026-12-15T12:00:00'
  source.tasks[3].end_date = '2026-12-17T11:00:00'
  source.dependencies = [{ ...source.dependencies[0], from_task_id: 'handover', to_task_id: 'first', active: true }]
  source.chartRows = ['group', 'first', 'second']
  const percents = () => prepareGanttExport(source, 'chart').tasks.map(t => t.percent_done)
  assert.deepEqual(percents(), [50, 0, 100])
  source.mode = 'manual'
  assert.deepEqual(percents(), [50, 20, 80])
  source.mode = 'auto'
  source.date = '2026-12-18T12:00:00'
  assert.deepEqual(percents(), [100, 100, 100])
  source.date = '2026-12-15T12:00:00'
  source.frozenProgress = [{ taskId: 'group', percent: 65 }, { taskId: 'first', percent: 30 }, { taskId: 'second', percent: 100 }]
  assert.deepEqual(percents(), [65, 30, 100])
})

test('empty chart never falls back to a full export and stale or duplicate row IDs cannot carry phantom dependencies', () => {
  const source = fixture()
  source.chartRows = ['missing','deleted']
  assert.throws(() => prepareGanttExport(source, 'chart'), /当前图表没有任务/)
  source.chartRows = ['group','missing','first','first','deleted']
  const chart = prepareGanttExport(source, 'chart')
  assert.deepEqual(chart.tasks.map(t => t.id), ['group','first'])
  assert.deepEqual(chart.dependencies, [])
  assert.throws(() => prepareGanttExport({ ...source, tasks: [] }, 'all'), /没有可导出/)
})

test('Project payload uses task codes, retains custom values and removes references to hidden parents', () => {
  const source = fixture()
  source.tasks[1].custom_values = { money:'12000.00' }
  source.tasks[1].custom_fields = [{ id:'money', name:'预算', type:'money' }]
  const payload = projectFilePayload(prepareGanttExport(source, 'chart'))
  assert.equal(payload.time_granularity, 'hour')
  assert.equal(payload.tasks[2].parent_task_code, 'T1')
  assert.deepEqual(payload.tasks[2].custom_values, { money:'12000.00' })
  assert.equal(payload.tasks[2].custom_fields?.[0].name, '预算')
  assert.deepEqual(payload.dependencies, [{from_task_code:'T2', to_task_code:'T4', lag:60, type:2, active:false}])
  const subset = prepareGanttExport({ ...source, chartRows:['first'] }, 'chart')
  assert.equal(projectFilePayload(subset).tasks[0].parent_task_code, null)
})
