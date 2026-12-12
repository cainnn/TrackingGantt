import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task, Dependency } from '../types'
import { analyzeSchedule, formatSlack, scheduleMinute } from '../lib/scheduleAnalysis'
import { runFullCascade } from '../lib/clientScheduling'
import { buildTaskScheduleEdit, resizeTaskSchedule } from '../lib/clientTaskEdit'
import { getPlanScheduleIssues, findPlanScheduleConflicts } from '../lib/planScheduleValidation'
import { addMinutesStr } from '../lib/clientTime'

const date = (n: number) => addMinutesStr('2030-01-01T09:00:00', n)!
function task(id: string, start: number, duration: number, extra: Partial<Task> = {}): Task {
  return { id, project_id: 'p', name: id, task_code: id, parent_id: null, assignee: null, start_date: date(start), end_date: date(start + duration),
    duration, duration_unit: 'minute', percent_done: 0, is_milestone: false, note: null, order_index: 0, is_deleted: false, deleted_at: null, created_at: '', updated_at: '', ...extra }
}
const dep = (from: string, to: string, type = 2, lag = 0, active = true): Dependency => ({ id: from + to, project_id: 'p', from_task_id: from, to_task_id: to, type, lag, active })

test('parallel predecessors expose slack and only the driving dependency is critical', () => {
  const tasks = [task('a', 0, 1440), task('b', 0, 2880), task('c', 0, 4320), task('d', 4320, 1440)]
  const deps = [dep('a', 'd'), dep('b', 'd'), dep('c', 'd')]
  const copy = structuredClone({ tasks, deps })
  const analysis = analyzeSchedule(tasks, deps)
  assert.deepEqual([...analysis.tasks.values()].map(t => t.totalSlack), [2880, 1440, 0, 0])
  assert.deepEqual([...analysis.criticalDependencies], ['cd'])
  assert.deepEqual({ tasks, deps }, copy)
  const collapsed = analyzeSchedule([tasks[0], tasks[1], task('d', 2880, 1440)], deps.slice(0, 2))
  assert.equal(collapsed.tasks.get('a')?.totalSlack, 1440)
  assert.deepEqual([...collapsed.criticalDependencies], ['bd'])
})

test('all four dependency types use the appropriate event endpoints with signed minute lag', () => {
  for (const type of [0, 1, 2, 3]) for (const lag of [-15, 20]) {
    const weight = (type & 2 ? 60 : 0) - (type & 1 ? 30 : 0) + lag
    const tasks = [task('a', 100, 60), task('b', 100 + weight, 30)]
    const result = analyzeSchedule(tasks, [dep('a', 'b', type, lag)], date(300))
    assert.equal(result.tasks.get('a')?.freeSlack, 0)
    assert.equal(result.tasks.get('b')?.freeSlack, 170 - weight)
    assert.equal(result.tasks.get('a')?.totalSlack, Math.min(140, 170 - weight))
    assert.equal(result.tasks.get('b')?.totalSlack, 170 - weight)
    assert.equal(getPlanScheduleIssues(tasks, [dep('a', 'b', type, lag)], { anchorDate: date(100), isMinute: true }).length, 0)
  }
})

test('inactive ancestors and dependencies do not influence horizon or critical chains', () => {
  const tasks = [task('a', 0, 30), task('b', 0, 20), task('parent', 0, 1000, { inactive: true }), task('hidden', 0, 1000, { parent_id: 'parent' })]
  const result = analyzeSchedule(tasks, [dep('a', 'b', 2, 0, false), dep('hidden', 'a')])
  assert.equal(result.tasks.get('a')?.totalSlack, 0)
  assert.equal(result.tasks.get('b')?.totalSlack, 10)
  assert.equal(result.tasks.has('hidden'), false)
  assert.deepEqual(findPlanScheduleConflicts(tasks, [dep('hidden', 'a')]), [])
})

test('manual dates are fixed anchors and incoming scheduling checks remain skipped', () => {
  const tasks = [task('a', 0, 100), task('manual', 10, 30, { auto_schedule: false, constraint_type: 'muststarton', constraint_date: date(500) }), task('b', 40, 20)]
  const deps = [dep('a', 'manual'), dep('manual', 'b')]
  const result = analyzeSchedule(tasks, deps)
  assert.equal(result.tasks.get('manual')?.totalSlack, null)
  assert.equal(result.tasks.get('b')?.totalSlack, 40)
  assert.deepEqual(findPlanScheduleConflicts(tasks, deps), [])
})

test('hard upper limits and deadlines propagate negative slack while deadlines only warn', () => {
  const tasks = [task('a', 0, 30), task('b', 30, 30, { deadline: date(50) })]
  const result = analyzeSchedule(tasks, [dep('a', 'b')])
  assert.equal(result.tasks.get('a')?.totalSlack, -10)
  assert.equal(result.tasks.get('b')?.totalSlack, -10)
  assert.deepEqual(findPlanScheduleConflicts(tasks, [dep('a', 'b')]), [])
  assert.equal(getPlanScheduleIssues(tasks, [dep('a', 'b')])[0].severity, 'warning')
  tasks[1] = { ...tasks[1], deadline: null, constraint_type: 'finishnolaterthan', constraint_date: date(50) }
  assert.equal(findPlanScheduleConflicts(tasks, [dep('a', 'b')]).length, 1)
  assert.equal(analyzeSchedule(tasks, [dep('a', 'b')]).tasks.get('a')?.totalSlack, -10)
})

test('contradictory lower constraints, bad dependencies and cycles never present fictitious slack', () => {
  const a = task('a', 0, 30, { constraint_type: 'startnoearlierthan', constraint_date: date(10) }), b = task('b', 30, 30)
  assert.equal(analyzeSchedule([a, b], [dep('a', 'b')]).tasks.get('b')?.totalSlack, null)
  const issues = getPlanScheduleIssues([task('a', 0, 30), task('b', 20, 30)], [dep('a', 'b')])
  assert.equal(issues[0].taskId, 'b'); assert.equal(issues[0].relatedTaskId, 'a'); assert.equal(issues[0].dependencyId, 'ab')
  const cyclic = analyzeSchedule([a, b, task('ok', 0, 60)], [dep('a', 'b'), dep('b', 'a')])
  assert.equal(cyclic.tasks.get('a')?.freeSlack, null)
  assert.equal(cyclic.tasks.get('a')?.totalSlack, null)
  assert.equal(cyclic.tasks.get('ok')?.totalSlack, 0)
  assert.ok(getPlanScheduleIssues([a, b], [dep('a', 'b'), dep('b', 'a')]).some(i => i.kind === 'cycle'))
})

test('summary start dependencies explicitly show unavailable metrics instead of misleading critical paths', () => {
  const tasks = [task('p', 0, 30), task('child', 0, 30, { parent_id: 'p' }), task('b', 30, 30), task('other', 0, 60)]
  const result = analyzeSchedule(tasks, [dep('p', 'b', 0)])
  assert.equal(result.tasks.get('child')?.totalSlack, null)
  assert.equal(result.tasks.get('b')?.totalSlack, null)
  assert.equal(result.tasks.get('other')?.totalSlack, 0)
  assert.equal(result.warnings.length, 1)
})

test('nested summary finish dependencies identify the driving leaf and preserve independent slack', () => {
  const tasks = [task('p', 0, 30), task('nested', 0, 30, { parent_id: 'p' }), task('a', 0, 10, { parent_id: 'nested' }),
    task('b', 0, 30, { parent_id: 'nested' }), task('d', 30, 10)]
  const result = analyzeSchedule(tasks, [dep('p', 'd')])
  assert.equal(result.tasks.get('a')?.totalSlack, 20)
  assert.equal(result.tasks.get('b')?.totalSlack, 0)
  assert.equal(result.tasks.get('d')?.totalSlack, 0)
  assert.deepEqual([...result.criticalDependencies], ['pd'])
  assert.deepEqual(result.warnings, [])
})

test('wall-clock schedule minutes keep calendar days stable across daylight saving boundaries', () => {
  assert.equal(scheduleMinute('2026-03-09T00:00:00')! - scheduleMinute('2026-03-08T00:00:00')!, 1440)
  assert.equal(scheduleMinute('2026-11-02T00:00:00')! - scheduleMinute('2026-11-01T00:00:00')!, 1440)
})

test('free slack respects the earliest successor gap and available project slack', () => {
  const tasks = [task('a', 0, 30), task('b', 45, 10), task('c', 90, 10)]
  const links = [dep('a', 'b', 2, 5), dep('a', 'c')]
  assert.equal(analyzeSchedule(tasks, links, date(120)).tasks.get('a')?.freeSlack, 10)
  tasks[0].deadline = date(34)
  assert.equal(analyzeSchedule(tasks, links, date(120)).tasks.get('a')?.freeSlack, 4)
})

test('a daily duration edit and a bar resize retain hourly dependency anchors on the critical path', () => {
  const day = 1440
  const predecessor = task('a', -540, day)
  const dependent = task('b', day - 540 + 180, day, { auto_schedule: true })
  const link = dep('a', 'b', 2, 180)
  const changed = { ...dependent, ...buildTaskScheduleEdit(dependent, [link], 'duration', '2', false) }
  assert.equal(changed.start_date, '2030-01-02T03:00:00')
  assert.equal(changed.end_date, '2030-01-04T03:00:00')
  const dragged = resizeTaskSchedule(dependent, 'end', changed.end_date!, false)
  assert.deepEqual(dragged, changed)
  const analysis = analyzeSchedule([predecessor, dragged], [link])
  assert.deepEqual(analysis.warnings, [])
  assert.deepEqual(analysis.criticalDependencies, new Set([link.id]))

  const finishLink = dep('a', 'b', 3, -180)
  const finishAnchored = task('b', -540 - 180, day, { auto_schedule: true })
  const extended = { ...finishAnchored, ...buildTaskScheduleEdit(finishAnchored, [finishLink], 'duration', '2', false) }
  assert.equal(extended.end_date, '2030-01-01T21:00:00')
  assert.equal(extended.start_date, '2029-12-30T21:00:00')
  assert.deepEqual(resizeTaskSchedule(finishAnchored, 'start', extended.start_date!, false), extended)
  // A three-hour lead leaves b with spare time until it gains a successor
  // whose finish determines the project end.
  assert.equal(analyzeSchedule([predecessor, extended], [finishLink]).tasks.get('b')?.totalSlack, 180)
  const handoff = task('c', day - 540 - 180, day)
  const next = dep('b', 'c')
  const withHandoff = analyzeSchedule([predecessor, extended, handoff], [finishLink, next])
  assert.deepEqual(withHandoff.criticalDependencies, new Set([finishLink.id, next.id]))
})

test('extending the equipment order from 5 to 15 days moves opening and replaces the driving branch', () => {
  const day = 1440
  const activity = (id: string, start: number, duration: number) =>
    task(id, start * day - 540, duration * day, { duration_unit: 'day', auto_schedule: true, is_milestone: duration === 0 })
  const order = activity('order', 0, 5)
  const tasks = [
    activity('permits', 0, 10), order, activity('demolition', 10, 4), activity('plumbing', 14, 6),
    activity('decor', 20, 4), activity('install', 20, 5), activity('prepare', 25, 5), activity('open', 30, 0),
  ]
  const links = [dep('permits', 'demolition'), dep('demolition', 'plumbing'), dep('order', 'plumbing'),
    dep('plumbing', 'decor'), dep('plumbing', 'install'), dep('decor', 'prepare'), dep('install', 'prepare'), dep('prepare', 'open')]
  const before = analyzeSchedule(tasks, links)
  assert.deepEqual([...before.criticalTasks], ['permits', 'demolition', 'plumbing', 'install', 'prepare', 'open'])
  assert.equal(before.tasks.get('order')?.freeSlack, 9 * day)
  assert.equal(before.tasks.get('order')?.totalSlack, 9 * day)
  assert.equal(before.tasks.get('decor')?.freeSlack, day)
  assert.equal(before.tasks.get('decor')?.totalSlack, day)
  assert.ok(before.criticalDependencies.has('demolitionplumbing'))
  assert.ok(!before.criticalDependencies.has('orderplumbing'))
  const edited = { ...order, ...buildTaskScheduleEdit(order, links, 'duration', '15', false) }
  const updated = tasks.map(t => t === order ? edited : t)
  const shifted = new Map(runFullCascade(updated, links, { isMinute: false }).map(t => [t.id, t]))
  assert.equal(shifted.get('open')?.start_date, activity('open', 31, 0).start_date)
  const after = analyzeSchedule(updated.map(t => shifted.get(t.id) ?? t), links)
  assert.deepEqual([...after.criticalTasks], ['order', 'plumbing', 'install', 'prepare', 'open'])
  assert.equal(after.tasks.get('permits')?.freeSlack, 0)
  assert.equal(after.tasks.get('permits')?.totalSlack, day)
  assert.equal(after.tasks.get('decor')?.freeSlack, day)
  assert.equal(after.tasks.get('order')?.totalSlack, 0)
  assert.ok(after.criticalDependencies.has('orderplumbing'))
  assert.ok(!after.criticalDependencies.has('demolitionplumbing'))
  assert.deepEqual(after.warnings, [])
})

test('tied branches include driving manual anchors and milestones but never assign float to fixed tasks', () => {
  const tasks = [task('p', 0, 60), task('nested', 0, 60, { parent_id: 'p' }),
    task('fixed', 0, 60, { parent_id: 'nested', auto_schedule: false }),
    task('early', 0, 45, { auto_schedule: false }), task('parallel', 15, 45),
    task('gate', 60, 0, { is_milestone: true })]
  const result = analyzeSchedule(tasks, [dep('fixed', 'gate'), dep('early', 'gate'), dep('parallel', 'gate')])
  assert.deepEqual(result.criticalTasks, new Set(['fixed', 'parallel', 'gate']))
  assert.deepEqual(result.criticalSummaries, new Set(['p', 'nested']))
  assert.equal(result.tasks.get('fixed')?.totalSlack, null)
  assert.equal(result.tasks.get('fixed')?.critical, true)
  assert.deepEqual(result.criticalDependencies, new Set(['fixedgate', 'parallelgate']))
  const later = analyzeSchedule([...tasks, task('until', 0, 70)], [dep('fixed', 'gate')])
  assert.deepEqual(later.criticalTasks, new Set(['until']))
  assert.equal(later.criticalSummaries.size, 0)
})

test('independent tasks use the latest active leaf date, even with inactive children and bad imports', () => {
  const result = analyzeSchedule([task('a', 0, 60), task('b', 30, 30), task('c', 0, 59),
    task('p', 0, 100), task('child', 0, 100, { parent_id: 'p', inactive: true }),
    task('invalid', 0, 90, { start_date: '2030-02-31' })], [])
  assert.deepEqual(result.criticalTasks, new Set(['a', 'b']))
  assert.equal(result.tasks.has('p'), false)
  assert.equal(result.tasks.get('invalid')?.totalSlack, null)
  assert.match(result.warnings.join(''), /日期/)
  assert.equal(scheduleMinute('2030-01-01T25:00'), null)
})

test('slack formatting preserves sub-day differences in daily plans and uses hours in hourly plans', () => {
  assert.equal(formatSlack(null, false), '—')
  assert.equal(formatSlack(0, false), '0天')
  assert.equal(formatSlack(9 * 1440, false), '+9天')
  assert.equal(formatSlack(60, false), '+1小时')
  assert.equal(formatSlack(-120, false), '-2小时')
  assert.equal(formatSlack(72 * 60, true), '+72小时')
  assert.equal(formatSlack(15, true), '+0.25小时')
})
