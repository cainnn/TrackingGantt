import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task, Dependency } from '../types'
import {
  buildStatusProposal, canRecordStatus, dueStatusTasks, forecastFinish, reusableChecks, statusCutoff,
  StatusInputError, suggestedCompletion, validateStatusRequest, type StatusCheck, type StatusRequest, type StatusSource,
} from '../lib/statusVersion'

const id = (n: number) => '1551c15b-1c2a-437b-bbbb-' + String(n).padStart(12, '0')
const day = (n: number) => '2026-12-' + String(n).padStart(2, '0') + 'T00:00:00'
function task(n: number, start = 1, end = 5, extra: Partial<Task> = {}): Task {
  return {
    id: id(n), name: '任务' + n, project_id: id(0), parent_id: null, task_code: String(n), order_index: n,
    start_date: day(start), end_date: day(end), duration: (end - start) * 1440, duration_unit: 'minute',
    percent_done: 0, assignee: null, auto_schedule: true, is_milestone: false, is_deleted: false,
    deleted_at: null, created_at: '', updated_at: '', note: null, ...extra,
  }
}
function link(a: number, b: number, type = 2, lag = 0): Dependency {
  return { id: id(a * 10 + b), project_id: id(0), from_task_id: id(a), to_task_id: id(b), type, lag }
}
const source = (tasks: Task[], dependencies: Dependency[] = []): StatusSource => ({
  plan: { tasks, dependencies, statusDate: day(2), progressMode: 'auto', revision: 'v1' },
  stages: {}, hourly: false, workspaceRevision: 1, latestId: null,
})
const done = (n: number): StatusCheck => ({ taskId: id(n), completed: true })
const delay = (n: number, remaining = 2): StatusCheck => ({ taskId: id(n), completed: false, remaining })
const request = (checks: StatusCheck[], extra: Partial<StatusRequest> = {}): StatusRequest => ({
  id: id(100), statusDate: day(5), note: '', progressMode: 'auto', workspaceRevision: 1, latestId: null, checks, ...extra,
})

test('only editable project managers, project owners, team managers and administrators can confirm status', () => {
  const p = { user_id: id(1), project_access: 'edit' }
  const u = { id: id(2), role: 'admin' }
  assert.equal(canRecordStatus(u, p), false)
  assert.equal(canRecordStatus(u, { ...p, is_project_manager: true }), true)
  assert.equal(canRecordStatus(u, { ...p, is_project_manager: true, project_access: 'view' }), false)
  assert.equal(canRecordStatus({ ...u, id: id(1) }, p), true)
  assert.equal(canRecordStatus({ ...u, role: 'administrator' }, p), true)
  for (const teamRole of ['manager', 'owner']) {
    assert.equal(canRecordStatus({ ...u, teamRole }, p), true)
    assert.equal(canRecordStatus({ ...u, teamRole }, { ...p, project_access: 'view' }), false)
    assert.equal(canRecordStatus({ ...u, teamRole, role: 'view' }, p), false)
  }
})

test('automatic 100% is never silently treated as a confirmed completion', () => {
  const t = task(1, 1, 2, { percent_done: 100 })
  assert.equal(suggestedCompletion(t, undefined, 'auto'), undefined)
  assert.equal(suggestedCompletion(t, 'open', 'auto'), false)
  assert.equal(suggestedCompletion(t, 'closed', 'auto'), true)
  assert.equal(suggestedCompletion(t, undefined, 'manual'), true)
  assert.equal(suggestedCompletion(t, 'in_progress', 'manual'), false)
  assert.equal(suggestedCompletion(task(1), 'done', 'manual'), false)
})

test('status cutoff includes due milestones but not parents, inactive branches, deleted, undated or future tasks', () => {
  const tasks = [
    task(1), task(2, 1, 5, { parent_id: id(1) }), task(3, 3, 3, { is_milestone: true }),
    task(4, 1, 2, { inactive: true }), task(5, 1, 2, { parent_id: id(4) }), task(6, 1, 6),
    task(7, 1, 2, { is_deleted: true }), task(8, 1, 3, { end_date: null }),
    task(9, 1, 5, { end_date: '2026-12-05T21:00:00' }),
  ]
  assert.deepEqual(dueStatusTasks(tasks, '2026-12-05', false).map(t => t.id), [id(2), id(3), id(9)])
  assert.deepEqual(dueStatusTasks(tasks, '2026-12-05T20:00', true).map(t => t.id), [id(2), id(3)])
  assert.equal(dueStatusTasks(tasks, '2026-12-05T21:00', true).length, 3)
})

test('status inputs reject bad dates, fractional hours, missing, duplicate or out-of-scope decisions', () => {
  for (const value of ['2026-02-30', '2026-12-01T09:30', '2026-12-05T00:00:01', '2026-12-01T24:00', '']) {
    assert.throws(() => statusCutoff(value, true), StatusInputError)
  }
  assert.throws(() => statusCutoff('2026-12-05T15:00', false), StatusInputError)
  assert.throws(() => validateStatusRequest(null, false), StatusInputError)
  assert.throws(() => validateStatusRequest(request([{ ...done(1), remaining: 1 }]), false), StatusInputError)
  assert.throws(() => validateStatusRequest(request([done(1)], { note: 'a'.repeat(1001) }), false), StatusInputError)
  assert.throws(() => validateStatusRequest(request([{ ...delay(1), note: 'one\0two' }]), false), StatusInputError)
  assert.equal(validateStatusRequest(request([done(1)], { note: undefined }), false).note, '')
  for (const remaining of [undefined, null, NaN, -1, 0, '2', 1.1, 1e10]) {
    assert.throws(() => validateStatusRequest(request([{ ...delay(1), remaining: remaining as number }]), false), StatusInputError)
  }
  for (const checks of [[], [done(1), done(1)], [done(2)]]) {
    assert.throws(() => buildStatusProposal(source([task(1), task(2, 6, 8)]), request(checks)), /遗漏/)
  }
  assert.throws(() => buildStatusProposal(source([]), request([])), /没有任务/)
})

test('re-reading after concurrent board updates retains only safe answers from the same plan and review', () => {
  const prev = source([task(1), task(2), task(3)])
  const checks = request([delay(1), done(2), done(3)])
  const fresh = { ...prev, workspaceRevision: 2 }
  assert.deepEqual(reusableChecks(prev, checks, fresh, 'auto'), checks.checks)
  assert.deepEqual(reusableChecks(prev, checks, { ...fresh, stages: { [id(2)]: 'open' },
    assignees: { [id(3)]: ['张工'] } }, 'auto'), [delay(1)])
  assert.deepEqual(reusableChecks(prev, checks, { ...fresh, latestId: id(777) }, 'auto'), [])
  assert.deepEqual(reusableChecks(prev, checks, { ...fresh, plan: { ...prev.plan, revision: 'v2' } }, 'auto'), [])
  assert.deepEqual(reusableChecks(prev, checks, fresh, 'manual'), [])
})

test('retains the original baseline, history input and manual percentages when rescheduling an automatic task', () => {
  const s = source([task(1, 1, 4, { percent_done: 32 }), task(2), task(3, 6, 8)])
  s.plan.planBaseline = { id: id(777), sourceVersionName: '立项基线', sourceVersionId: null,
    sourceCreatedAt: day(1), tasks: s.plan.tasks, reason: '' }
  s.stages[id(2)] = 'closed'
  const before = structuredClone(s)
  const p = buildStatusProposal(s, request([delay(1), done(2)]))
  assert.deepEqual(s, before)
  assert.equal(p.tasks[0].end_date, day(7))
  assert.equal(p.tasks[0].duration, 6 * 1440)
  assert.equal(p.tasks[0].percent_done, 32)
  assert.equal(p.stages[id(2)], 'closed')
  assert.equal(p.stages[id(1)], 'in_progress')
  assert.equal(p.records[0].beforePercent, 100)
  assert.equal(p.records[0].percent, 67)
  assert.equal(p.records[2].check, undefined)
  assert.deepEqual(p.summary, { hourly: false, mode: 'auto', total: 3, completed: 1, due: 2, unfinished: 1,
    progress: 67, shifted: 0, baselineName: '立项基线' })
})

test('manual mode records actual progress and validates completion independently of the forecast', () => {
  const s = source([task(1), task(2)])
  for (const percent of [undefined, -1, 50.5, 100, 120]) {
    assert.throws(() => validateStatusRequest(request([{ ...delay(1), percent }, done(2)], { progressMode: 'manual' }), false), /比例/)
  }
  const p = buildStatusProposal(s, validateStatusRequest(request([{ ...delay(1), percent: 24, note: ' 等待到货 ' }, done(2)],
    { progressMode: 'manual' }), false))
  assert.deepEqual(p.tasks.map(t => t.percent_done), [24, 100])
  assert.equal(p.records[0].check?.note, '等待到货')
  assert.equal(p.records[0].percent, 24)
  assert.equal(p.stages[id(2)], 'done')
  assert.equal(p.summary.progress, 54)
})

test('deferred hourly milestones remain zero duration and forecasts use wall time across DST', () => {
  assert.equal(forecastFinish('2026-03-08T01:00', 3, true), '2026-03-08T04:00:00')
  assert.equal(forecastFinish('2026-12-31', 1, false), '2027-01-01T00:00:00')
  const s = source([task(1, 5, 5, { is_milestone: true })])
  const p = buildStatusProposal({ ...s, hourly: true }, request([delay(1, 3)], { statusDate: '2026-12-05T23:00' }))
  assert.equal(p.tasks[0].start_date, '2026-12-06T02:00:00')
  assert.equal(p.tasks[0].end_date, p.tasks[0].start_date)
  assert.equal(p.tasks[0].duration, 0)
  assert.equal(p.records[0].kind, 'milestone')
})

test('summary updates roll up and shift only affected automatic successors, keeping lags and durations', () => {
  const s = source([task(1), task(2, 1, 5, { parent_id: id(1) }), task(3, 6, 7), task(4, 7, 9),
    task(5, 10, 11), task(6, 5, 6)], [link(1, 3, 2, 1440), link(3, 4), link(2, 5), { ...link(2, 6), active: false }])
  const p = buildStatusProposal(s, request([delay(2)]))
  assert.deepEqual(p.tasks.map(t => t.end_date), [day(7), day(7), day(9), day(11), day(11), day(6)])
  assert.equal(p.summary.shifted, 2)
  assert.equal(p.summary.total, 5)
  assert.equal(p.records[0].kind, 'summary')
  assert.equal(p.records[0].percent, p.records[1].percent)
})

test('successors that are also overdue retain only their own remaining work after a delayed predecessor', () => {
  const s = source([task(1, 1, 3), task(2, 3, 5)], [link(1, 2)])
  const p = buildStatusProposal(s, request([delay(1, 3), delay(2, 4)]))
  assert.equal(p.tasks[1].start_date, day(8))
  assert.equal(p.tasks[1].end_date, day(12))
  assert.equal(p.tasks[1].duration, 4 * 1440)
  assert.throws(() => buildStatusProposal(s, request([delay(1), done(2)])), StatusInputError)
})

test('SS, SF, FS and FF can independently move future work and allow negative lags', () => {
  for (const [type, finish] of [[0, 9], [1, 8], [2, 9], [3, 8]]) {
    const s = source([task(1, 5, 5, { is_milestone: true }), task(2, 5, 6)], [link(1, 2, type, -1440)])
    const p = buildStatusProposal(s, request([delay(1, 4)]))
    assert.equal(p.tasks[1].end_date, day(finish))
  }
})

test('manual successors remain in place with a warning, new hard conflicts block saving', () => {
  const s = source([task(1), task(2, 5, 7, { auto_schedule: false })], [link(1, 2)])
  const p = buildStatusProposal(s, request([delay(1)]))
  assert.equal(p.tasks[1].start_date, day(5))
  assert.equal(p.warnings.length, 1)
  const fixed = task(1, 1, 5, { constraint_type: 'mustfinishon', constraint_date: day(5) })
  assert.throws(() => buildStatusProposal(source([fixed]), request([delay(1)])), StatusInputError)
})

test('a new review on the same date does not demand the same remaining work twice', () => {
  const first = buildStatusProposal(source([task(1), task(2, 7, 10)]), request([delay(1)]))
  const second = buildStatusProposal(source(first.tasks), request([]))
  assert.equal(second.summary.due, 0)
  assert.equal(second.records.length, 2)
  assert.deepEqual(second.tasks, first.tasks)
})

test('an unchanged source endpoint and a hidden ancestor link do not reschedule an unrelated task', () => {
  const s = source([task(1, 3, 5), task(2, 3, 5, { parent_id: id(1) }), task(3, 1, 6)], [link(1, 2), link(2, 3, 0)])
  const p = buildStatusProposal(s, request([delay(2)]))
  assert.equal(p.tasks[0].end_date, day(7))
  assert.equal(p.tasks[2].start_date, day(1))
  assert.equal(p.summary.shifted, 0)
})

test('the persisted project and task percentages use wall-clock hours on a daylight-saving boundary', () => {
  const previous = process.env.TZ
  try {
    const start = '2026-03-08T00:00:00', statusDate = '2026-03-08T04:00:00'
    const s = source([task(1, 1, 1, { start_date: start, end_date: statusDate, duration: 240 })])
    for (const tz of ['America/Los_Angeles', 'Asia/Shanghai']) {
      process.env.TZ = tz
      const p = buildStatusProposal({ ...s, hourly: true }, request([delay(1, 4)], { statusDate }))
      assert.equal(p.summary.progress, 50)
      assert.equal(p.records[0].percent, 50)
    }
  } finally {
    if (previous == null) delete process.env.TZ
    else process.env.TZ = previous
  }
})
