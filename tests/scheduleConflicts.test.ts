import test from 'node:test'
import assert from 'node:assert/strict'
import { getNewScheduleConflicts } from '../lib/scheduleConflicts'
import { findPlanScheduleConflicts } from '../lib/planScheduleValidation'
import { runFullCascade } from '../lib/clientScheduling'
import { addMinutesStr } from '../lib/clientTime'
import type { Task, Dependency } from '../types'

const date = (n: number) => addMinutesStr('2030-01-01T00:00:00', n)!
const task = (id: string, start: number, end: number, extra: Partial<Task> = {}): Task => ({
  id, name: id, project_id: 'p', parent_id: null, task_code: id, start_date: date(start), end_date: date(end), duration: end - start,
  duration_unit: 'minute', auto_schedule: true, percent_done: 0, is_milestone: false, is_deleted: false,
  assignee: null, note: null, order_index: 0, deleted_at: null, created_at: '', updated_at: '', ...extra,
})
const dep = (type = 2, lag = 0): Dependency => ({ id: 'ab', project_id: 'p', from_task_id: 'a', to_task_id: 'b', type, lag })
const plan = (tasks: Task[], dependencies: Dependency[] = []) => ({ tasks, dependencies })

test('each dependency type uses the right endpoints and lag, with precise minute differences', () => {
  const tasks = [task('a', 10, 30), task('b', 5, 15)]
  for (const [type, lag, difference] of [[0, 0, 5], [1, 10, 5], [2, -10, 15], [3, 0, 15]]) {
    const issues = getNewScheduleConflicts(plan(tasks), plan(tasks, [dep(type, lag)]))
    assert.equal(issues.length, 1)
    assert.equal(issues[0].differenceMinutes, difference)
    assert.equal(issues[0].dependencyId, 'ab')
    assert.match(issues[0].detail, new RegExp(['SS', 'SF', 'FS', 'FF'][type]))
  }
})

test('fixed task remains in place and explains the immovable downstream task after cascade', () => {
  const tasks = [task('a', 0, 1440), task('b', 1440, 2880, { constraint_type: 'muststarton', constraint_date: date(1440) })]
  const changed = [task('a', 0, 2880), tasks[1]]
  const updates = new Map(runFullCascade(changed, [dep()]).map(t => [t.id, t]))
  const after = plan(changed.map(t => updates.get(t.id) ?? t), [dep()])
  const issues = getNewScheduleConflicts(plan(tasks, [dep()]), after)
  assert.equal(issues.length, 1)
  assert.equal(after.tasks[1].start_date, date(1440))
  assert.equal(issues[0].differenceMinutes, 1440)
  assert.match(issues[0].cause, /必须于指定日期开始/)
  assert.match(issues[0].suggestion, /放宽/)
})

test('manual conflicts are visible warnings; existing save policy remains unchanged', () => {
  const tasks = [task('a', 0, 20), task('b', 10, 30, { auto_schedule: false })]
  const after = plan(tasks, [dep()])
  const issues = getNewScheduleConflicts(plan(tasks), after)
  assert.equal(issues[0].severity, 'warning')
  assert.match(issues[0].cause, /手动排程/)
  assert.deepEqual(findPlanScheduleConflicts(after.tasks, after.dependencies), [])
})

test('upper limits, exact finish and deadlines explain violations independently', () => {
  for (const [type, target] of [['startnolaterthan', 5], ['finishnolaterthan', 15], ['mustfinishon', 15]] as const) {
    const base = task('a', 10, 20)
    const issues = getNewScheduleConflicts(plan([base]), plan([{ ...base, constraint_type: type, constraint_date: date(Number(target)) }]))
    assert.equal(issues[0].kind, 'constraint')
    assert.equal(issues[0].differenceMinutes, 5)
  }
  const base = task('a', 0, 1440, { deadline: date(1440) })
  const issues = getNewScheduleConflicts(plan([base]), plan([{ ...base, end_date: date(2880) }]))
  assert.equal(issues[0].severity, 'warning')
  assert.equal(issues[0].kind, 'deadline')
  assert.equal(issues[0].differenceMinutes, 1440)
})

test('unchanged or improving legacy conflicts do not repeat; worsened conflicts do', () => {
  const before = plan([task('a', 0, 30), task('b', 10, 20)], [dep()])
  assert.deepEqual(getNewScheduleConflicts(before, { ...before, tasks: before.tasks.map(t => ({ ...t, name: 'renamed', assignee: 'owner' })) }), [])
  assert.deepEqual(getNewScheduleConflicts(before, plan([task('a', 0, 25), before.tasks[1]], before.dependencies)), [])
  const issues = getNewScheduleConflicts(before, plan([task('a', 0, 40), before.tasks[1]], before.dependencies))
  assert.equal(issues.length, 1)
  assert.equal(issues[0].differenceMinutes, 30)
})

test('inactive relations, inactive ancestor branches and summary self-relations do not warn', () => {
  const tasks = [task('p', 0, 30, { inactive: true }), task('a', 0, 30, { parent_id: 'p' }), task('b', 10, 20)]
  assert.deepEqual(getNewScheduleConflicts(plan(tasks), plan(tasks, [dep()])), [])
  const active = tasks.map(t => ({ ...t, inactive: false }))
  assert.deepEqual(getNewScheduleConflicts(plan(active), plan(active, [{ ...dep(), active: false }])), [])
  assert.deepEqual(getNewScheduleConflicts(plan(active), plan(active, [{ ...dep(), from_task_id: 'p', to_task_id: 'a' }])), [])
})

test('invalid imported relations and cycles receive actionable warnings', () => {
  const tasks = [task('a', 0, 0), task('b', 0, 0)]
  const missing = getNewScheduleConflicts(plan(tasks), plan(tasks, [{ ...dep(), from_task_id: 'missing' }]))
  assert.equal(missing[0].kind, 'missing')
  const cycles = getNewScheduleConflicts(plan(tasks, [dep()]), plan(tasks, [dep(), { ...dep(), id: 'ba', from_task_id: 'b', to_task_id: 'a' }]))
  assert.equal(cycles.filter(i => i.kind === 'cycle').length, 2)
})
