import test from 'node:test'
import assert from 'node:assert/strict'
import { progressBasis, progressDate, validReportedPercent, computeProjectProgressPercent, computeSummaryProgressMap, computeTaskProgress } from '../lib/projectProgress'
import type { Task } from '../types'

test('reports keep the inactive cutoff private to the status-date mode and respect project precision', () => {
  const base = { status_date:'2026-12-01T14:00:00', time_granularity:'hour' as const }
  assert.equal(progressBasis({...base, progress_mode:'manual'}), '普通模式 · 实际填报')
  assert.equal(progressBasis({...base, progress_mode:'auto'}), '状态时间 2026-12-01 14:00')
  assert.equal(progressBasis({...base, time_granularity:'day'}), '状态日期 2026-12-01')
  assert.equal(progressBasis({...base, status_date:null}), '状态时间 未设置')
})

function task(partial: Partial<Task> & Pick<Task, 'id'>): Task {
  const base: Task = {
    id: partial.id,
    project_id: 'project-1',
    parent_id: null,
    task_code: partial.task_code ?? partial.id,
    name: partial.name ?? partial.id,
    assignee: null,
    start_date: partial.start_date ?? '2026-06-01T00:00:00',
    end_date: partial.end_date ?? '2026-06-03T00:00:00',
    duration: partial.duration ?? 2880,
    duration_unit: 'minute',
    percent_done: partial.percent_done ?? 0,
    is_milestone: false,
    note: null,
    order_index: 0,
    is_deleted: false,
    deleted_at: null,
    created_at: '2026-06-01T00:00:00',
    updated_at: '2026-06-01T00:00:00',
  }
  return { ...base, ...partial, id: partial.id }
}

test('computes time based task percent from status date', () => {
  assert.equal(computeTaskProgress(task({ id: 'task-1' }), '2026-06-02T00:00:00'), 50)
})

test('date-only status lines use the same local midnight as task dates in western time zones', () => {
  const previous = process.env.TZ
  try {
    process.env.TZ = 'America/Los_Angeles'
    const t = task({ id: 'local', start_date: '2026-11-02T00:00:00', end_date: '2026-11-03T00:00:00', duration: 1440 })
    assert.equal(computeTaskProgress(t, '2026-11-02'), 0)
    assert.equal(computeTaskProgress(t, '2026-11-03'), 100)
    assert.equal(computeProjectProgressPercent([t], '2026-11-03'), 100)
    assert.equal(computeTaskProgress({ ...t, start_date: '2026-11-02', end_date: '2026-11-03' }, '2026-11-02T12:00:00'), 50)
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})

test('computes project progress from leaf tasks only', () => {
  const tasks = [
    task({ id: 'summary', duration: 10000 }),
    task({ id: 'leaf-1', parent_id: 'summary', duration: 60, percent_done: 100 }),
    task({ id: 'leaf-2', parent_id: 'summary', duration: 60, percent_done: 0 }),
  ]

  assert.equal(computeProjectProgressPercent(tasks), 50)
})

test('summary progress decreases when child tasks move later against the same status date', () => {
  const statusDate = '2026-06-05T00:00:00'
  const original = [
    task({ id: 'summary', duration: 10 * 1440, start_date: '2026-06-01T00:00:00', end_date: '2026-06-11T00:00:00' }),
    task({ id: 'leaf-1', parent_id: 'summary', duration: 10 * 1440, start_date: '2026-06-01T00:00:00', end_date: '2026-06-11T00:00:00' }),
  ]
  const movedLater = [
    task({ id: 'summary', duration: 10 * 1440, start_date: '2026-06-03T00:00:00', end_date: '2026-06-13T00:00:00' }),
    task({ id: 'leaf-1', parent_id: 'summary', duration: 10 * 1440, start_date: '2026-06-03T00:00:00', end_date: '2026-06-13T00:00:00' }),
  ]

  const originalPct = computeSummaryProgressMap(original, statusDate).get('summary')
  const movedPct = computeSummaryProgressMap(movedLater, statusDate).get('summary')

  assert.equal(originalPct, 40)
  assert.equal(movedPct, 20)
  assert.ok(movedPct < originalPct)
})

test('root and child summary progress decrease when task 14 is dragged later', () => {
  const statusDate = '2026-05-29T00:00:00'
  const root = task({
    id: 'cdn',
    name: 'CDN七期集成项目',
    start_date: '2026-03-10T00:00:00',
    end_date: '2026-08-31T00:00:00',
    duration: 174 * 1440,
  })
  const childSummary = task({
    id: 'self-platform',
    parent_id: 'cdn',
    name: '咪咕自研平面集成进度',
    start_date: '2026-03-10T00:00:00',
    end_date: '2026-08-31T00:00:00',
    duration: 174 * 1440,
  })
  const completed = [
    task({ id: 'done-1', parent_id: 'self-platform', start_date: '2026-03-10T00:00:00', end_date: '2026-03-16T00:00:00', duration: 6 * 1440 }),
    task({ id: 'done-2', parent_id: 'self-platform', start_date: '2026-03-16T00:00:00', end_date: '2026-03-23T00:00:00', duration: 7 * 1440 }),
    task({ id: 'done-3', parent_id: 'self-platform', start_date: '2026-03-23T00:00:00', end_date: '2026-03-29T00:00:00', duration: 6 * 1440 }),
    task({ id: 'done-4', parent_id: 'self-platform', start_date: '2026-04-21T00:00:00', end_date: '2026-05-28T00:00:00', duration: 37 * 1440 }),
  ]
  const task14 = task({
    id: 'task-14',
    task_code: '14',
    parent_id: 'self-platform',
    name: '直播业务策略开通',
    start_date: '2026-05-26T00:00:00',
    end_date: '2026-07-15T00:00:00',
    duration: 50 * 1440,
  })
  const laterTask14 = {
    ...task14,
    start_date: '2026-05-29T00:00:00',
    end_date: '2026-07-18T00:00:00',
  }

  const before = computeSummaryProgressMap([root, childSummary, ...completed, task14], statusDate)
  const after = computeSummaryProgressMap([root, childSummary, ...completed, laterTask14], statusDate)

  assert.ok((after.get('self-platform') ?? 0) < (before.get('self-platform') ?? 0))
  assert.ok((after.get('cdn') ?? 0) < (before.get('cdn') ?? 0))
})

test('manual reporting survives date changes and switches back to automatic tracking', () => {
  const leaf = task({ id: 'a', percent_done: 35 })
  assert.equal(computeTaskProgress(leaf, '2026-06-02'), 50)
  assert.equal(computeTaskProgress(leaf, '2026-06-02', 'manual'), 35)
  assert.equal(computeTaskProgress(leaf, '2026-06-04', 'auto'), 100)
  assert.equal(computeTaskProgress(leaf, '2026-06-04', 'manual'), 35)
  assert.equal(computeTaskProgress(leaf, null, 'manual'), 35)
})

test('manual summary and project progress weight the reported work of active leaves', () => {
  const tasks = [task({ id: 'parent', percent_done: 99 }),
    task({ id: 'a', parent_id: 'parent', duration: 60, percent_done: 20 }),
    task({ id: 'b', parent_id: 'parent', duration: 180, percent_done: 80, end_date:null }),
    task({ id: 'deleted', parent_id: 'parent', is_deleted: true, percent_done:100 }),
    task({ id: 'milestone', parent_id: 'parent', duration: 0, percent_done:100, is_milestone:true })]
  assert.equal(computeSummaryProgressMap(tasks, null, 'manual').get('parent'), 65)
  assert.equal(computeProjectProgressPercent(tasks, '2026-07-01', 'manual'), 65)
})

test('reported completion accepts only whole percentages including zero and one hundred', () => {
  for (const p of [0, 1, 99, 100]) assert.equal(validReportedPercent(p), true)
  for (const p of [-1, 101, 10.5, null, '', '10', NaN]) assert.equal(validReportedPercent(p), false)
})

test('a long automatic task with one hour remaining is still incomplete', () => {
  const t = task({ id: 'long', start_date: '2026-12-01T00:00:00', end_date: '2026-12-20T00:00:00' })
  assert.equal(computeTaskProgress(t, '2026-12-19T23:00:00'), 99)
  assert.equal(computeTaskProgress(t, '2026-12-20T00:00:00'), 100)
})

test('day cutoffs include same-day finishes while hourly cutoffs preserve midnight and the exact hour', () => {
  const t = task({ id: 't', end_date: '2026-06-02T12:00:00', duration: 2160, percent_done: 33 })
  const date = '2026-06-02T00:00:00'
  assert.equal(computeTaskProgress(t, progressDate(date, false)), 100)
  assert.equal(computeProjectProgressPercent([t], progressDate(date, false)), 100)
  assert.equal(computeTaskProgress(t, progressDate(date, true)), 67)
  assert.equal(computeTaskProgress(t, progressDate('2026-06-02T11:00:00', true)), 97)
  assert.equal(computeTaskProgress(t, progressDate(t.end_date, true)), 100)
  assert.equal(computeTaskProgress(t, progressDate(date, false), 'manual'), 33)
  assert.equal(computeTaskProgress({ ...t, start_date: null }, progressDate(date, false)), 100)
  assert.equal(computeTaskProgress(t, null), 33)
  assert.equal(computeTaskProgress(task({ id: 'future' }), progressDate(date, false)), 50)
})
