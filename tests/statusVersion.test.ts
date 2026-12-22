import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task, Dependency } from '../types'
import { scheduleStatusTasks, waitingForPredecessors } from '../lib/statusScheduling'
import { projectSettings } from '../lib/projectSettings'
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

test('the status date decides completion even when stale board labels or reported percentages disagree', () => {
  const t = task(1, 1, 2, { percent_done: 100 })
  for (const stage of [undefined, 'open', 'in_progress', 'closed', 'done'] as const) {
    assert.equal(suggestedCompletion({ ...t, percent_done: 0 }, stage, 'auto', day(2)), true)
    assert.equal(suggestedCompletion(t, stage, 'auto', day(5)), true)
    assert.equal(suggestedCompletion(t, stage, 'auto', day(1)), false)
  }
  assert.equal(suggestedCompletion(t, undefined, 'manual', day(1)), true)
  assert.equal(suggestedCompletion(t, 'in_progress', 'manual', day(5)), true)
  assert.equal(suggestedCompletion(task(1), 'done', 'manual', day(5)), false)
})

test('disabling automatic scheduling still freezes the same waiting progress as the live chart', () => {
  const s = source([task(1,1,3),task(2,3,4),task(3,4,5)], [link(1,2),link(2,3)])
  s.plan.projectSettings = {...projectSettings(),autoSchedule:false}
  const proposal = buildStatusProposal(s,request([delay(1)]))
  assert.deepEqual(proposal.tasks.slice(1),s.plan.tasks.slice(1))
  assert.deepEqual(proposal.records.slice(1).map(row=>row.percent),[0,0])
  assert.equal(proposal.summary.deferred,2)
  assert.equal(proposal.summary.shifted,0)
  assert.deepEqual([...waitingForPredecessors(proposal.tasks,s.plan.dependencies,day(5),false).keys()],[id(2),id(3)])
})

test('default review closes due tasks and milestones and reopens a future task without changing the source', () => {
  const s = source([task(1, 1, 2), task(2, 5, 5, { is_milestone: true }), task(3, 6, 8, { percent_done: 100 })])
  s.stages = { [id(1)]: 'open', [id(2)]: 'in_progress', [id(3)]: 'closed' }
  const checks = dueStatusTasks(s.plan.tasks, day(5), false).map(t => ({
    taskId: t.id, completed: suggestedCompletion(t, s.stages[t.id], 'auto', day(5)),
  }))
  const p = buildStatusProposal(s, request(checks))
  assert.deepEqual(p.records.map(r => [r.stage, r.percent]), [['done', 100], ['done', 100], ['open', 0]])
  assert.equal(p.summary.completed, 2)
  assert.equal(s.stages[id(3)], 'closed')
  assert.equal(s.plan.tasks[0].percent_done, 0)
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

test('summary updates preserve the dates and work of every successor, including indirect, inactive and lagged links', () => {
  const s = source([task(1), task(2, 1, 5, { parent_id: id(1) }), task(3, 6, 7), task(4, 7, 9),
    task(5, 10, 11), task(6, 5, 6)], [link(1, 3, 2, 1440), link(3, 4), link(2, 5), { ...link(2, 6), active: false }])
  const p = buildStatusProposal(s, request([delay(2)]))
  assert.deepEqual(p.tasks.map(t => t.end_date), [day(7), day(7), day(7), day(9), day(11), day(6)])
  assert.deepEqual(p.tasks.slice(2), s.plan.tasks.slice(2))
  assert.equal(p.summary.shifted, 0)
  assert.equal(p.warnings.length, 1)
  assert.match(p.warnings[0], /任务3.*任务1.*保留后续任务的原排期/)
  assert.deepEqual(p.records[2].driver?.predecessors, ['任务1'])
  assert.equal(p.records[5].driver, undefined)
  assert.equal(p.summary.total, 5)
  assert.equal(p.records[0].kind, 'summary')
  assert.equal(p.records[0].percent, p.records[1].percent)
})

test('two explicitly submitted estimates for due tasks each retain their own remaining work', () => {
  const s = source([task(1, 1, 3), task(2, 3, 5)], [link(1, 2)])
  const p = buildStatusProposal(s, request([delay(1, 3), delay(2, 4)]))
  assert.equal(p.tasks[1].start_date, day(8))
  assert.equal(p.tasks[1].end_date, day(12))
  assert.equal(p.tasks[1].duration, 4 * 1440)
  assert.throws(() => buildStatusProposal(s, request([delay(1), done(2)])), StatusInputError)
})

test('SS, SF, FS and FF preserve future work and negative lags when a due milestone moves', () => {
  for (const type of [0, 1, 2, 3]) {
    const s = source([task(1, 5, 5, { is_milestone: true }), task(2, 5, 6)], [link(1, 2, type, -1440)])
    const p = buildStatusProposal(s, request([delay(1, 4)]))
    assert.deepEqual(p.tasks[1], s.plan.tasks[1])
    assert.equal(p.records[1].moved, false)
    assert.equal(p.tasks[0].start_date, day(9))
    assert.equal(p.warnings.length, 1)
    assert.match(p.warnings[0], /任务2.*任务1/)
    assert.equal(s.plan.dependencies[0].lag, -1440)
  }
})

test('FS blocks progress while both review modes preserve a manually scheduled successor', () => {
  const s = source([task(1), task(2, 5, 7, { auto_schedule: false })], [link(1, 2)])
  const auto = buildStatusProposal(s, request([delay(1)]))
  assert.deepEqual(auto.tasks[1], s.plan.tasks[1])
  assert.equal(auto.records[1].driver?.waiting, true)
  assert.equal(auto.records[1].percent, 0)
  assert.equal(auto.warnings.length, 1)
  assert.equal(auto.tasks[1].auto_schedule, false)
  const p = buildStatusProposal(s, request([{ ...delay(1), percent: 0 }], { progressMode: 'manual' }))
  assert.equal(p.tasks[1].start_date, day(5))
  assert.equal(p.warnings.length, 1)
  const fixed = task(1, 1, 5, { constraint_type: 'mustfinishon', constraint_date: day(5) })
  assert.throws(() => buildStatusProposal(source([fixed]), request([delay(1)])), StatusInputError)
})

test('an unfinished predecessor invalidates prior completion through a full FS chain, including a milestone', () => {
  const s = source([task(3, 4, 5), task(2, 2, 4), task(1, 1, 2), task(4, 5, 5, { is_milestone: true }),
    task(5, 2, 4)], [link(1, 2), link(2, 3, 2, 1440), link(3, 4), { ...link(1, 5), active: false }])
  s.stages[id(2)] = 'done'
  s.stages[id(3)] = 'closed'
  const before = structuredClone(s)
  const proposal = buildStatusProposal(s, request([delay(1, 2), done(5)]))
  assert.deepEqual(proposal.tasks.map(t => [t.start_date, t.end_date]), [
    [day(4), day(5)], [day(2), day(4)], [day(1), day(7)], [day(5), day(5)], [day(2), day(4)],
  ])
  assert.equal(proposal.summary.due, 5)
  assert.equal(proposal.summary.deferred, 3)
  assert.equal(proposal.summary.unfinished, 4)
  assert.equal(proposal.summary.shifted, 0)
  assert.equal(proposal.summary.progress, 55) // (4 days on task 1 + 2 on task 5) / 11 days
  assert.equal(proposal.summary.completed, 1)
  for (const n of [2, 3, 4]) {
    const r = proposal.records.find(r => r.taskId === id(n))!
    assert.equal(r.percent, 0)
    assert.equal(r.stage, 'open')
    assert.equal(r.moved, false)
    assert.equal(r.check, undefined)
    assert.deepEqual(r.driver, { waiting: true, deferred: true, predecessors: ['任务' + (n - 1)] })
  }
  assert.deepEqual(s, before)
  assert.throws(() => buildStatusProposal(s, request([delay(1), done(2), done(5)])), /任务2.*任务1.*不能确认/)
  assert.throws(() => buildStatusProposal(s, request([delay(1)])), /遗漏/)
})

test('the review form immediately withdraws a downstream choice even before a remaining estimate is entered', () => {
  const s = source([task(1, 1, 2), task(2, 2, 3), task(3, 3, 4)], [link(1, 2), link(2, 3)])
  const draft = new Map([done(1), done(2), done(3)].map(c => [c.taskId, c]))
  assert.equal(scheduleStatusTasks(s, day(5), 'auto', draft, true).drivers.size, 0)
  draft.set(id(1), { taskId: id(1), completed: false })
  const pending = scheduleStatusTasks(s, day(5), 'auto', draft, true)
  for (const n of [2, 3]) {
    assert.equal(pending.drivers.get(id(n))?.deferred, true)
    assert.ok(pending.tentative.has(id(n)))
  }
  draft.set(id(1), delay(1, 4))
  const ready = scheduleStatusTasks(s, day(5), 'auto', draft, true)
  assert.equal(ready.tentative.size, 0)
  assert.deepEqual(ready.tasks.slice(1), s.plan.tasks.slice(1))
  draft.set(id(1), done(1))
  assert.equal(scheduleStatusTasks(s, day(5), 'auto', draft, true).drivers.size, 0)
})

test('latest predecessor governs waiting, while released overlaps keep the saved dates and require review', () => {
  const s = source([task(1, 1, 3), task(2, 2, 4), task(3, 2, 4), task(4, 1, 3)],
    [link(1, 3, 2, 1440), link(2, 3), link(1, 4)])
  const p = buildStatusProposal(s, request([delay(1, 2), delay(2, 5)]))
  assert.deepEqual(p.records[2].driver?.predecessors, ['任务2'])
  assert.deepEqual(p.tasks.slice(2), s.plan.tasks.slice(2))
  assert.equal(p.records[2].percent, 0)
  assert.throws(() => buildStatusProposal(s, request([done(1), done(2), done(4)])), /遗漏/)
  const released = buildStatusProposal(s, request([done(1), done(2), done(3), done(4)]))
  assert.deepEqual(released.tasks, s.plan.tasks)
  assert.equal(released.records[2].stage, 'done')
  assert.equal(released.records[2].percent, 100)
  assert.equal(released.records[2].driver, undefined)
})

test('a future task cannot stay marked completed when an FS release is still in the future', () => {
  const s = source([task(1, 1, 8), task(2, 8, 9), task(3, 2, 3)], [link(1, 2), link(1, 3)])
  s.stages[id(2)] = 'done'
  s.stages[id(3)] = 'closed'
  const p = buildStatusProposal(s, request([]))
  assert.equal(p.records[1].stage, 'open')
  assert.equal(p.records[1].moved, false)
  assert.equal(p.records[2].stage, 'open')
  assert.deepEqual(p.tasks[2], s.plan.tasks[2])
  assert.equal(p.summary.completed, 0)
  assert.equal(p.summary.deferred, 1)
})

test('manual reporting rejects actual work before FS release and preserves the reported values', () => {
  const s = source([task(1, 1, 2), task(2, 2, 3, { auto_schedule: false, percent_done: 100 })], [link(1, 2)])
  const first = { ...delay(1), percent: 60 }
  for (const check of [done(2), { ...delay(2), percent: 25 }]) {
    assert.throws(() => buildStatusProposal(s, request([first, check], { progressMode: 'manual' })), /任务2.*前置.*任务1/)
  }
  assert.equal(s.plan.tasks[1].percent_done, 100)
})

test('hourly cutoff keeps FS lag and duration, a permitted lead or a start-to-start link allows overlap', () => {
  const hours = (n: number) => day(5).slice(0, 11) + String(n).padStart(2, '0') + ':00:00'
  const t = (n: number, a: number, b: number) => task(n, 5, 5, { start_date: hours(a), end_date: hours(b), duration: (b - a) * 60 })
  const s = { ...source([t(1, 7, 9), t(2, 10, 12), t(3, 7, 8), t(4, 9, 10)],
    [link(1, 2, 2, 60), link(1, 3, 0), link(1, 4, 2, -300)]), hourly: true }
  const p = buildStatusProposal(s, request([delay(1, 2), done(3), done(4)], { statusDate: hours(12) }))
  assert.deepEqual(p.tasks[1], s.plan.tasks[1])
  assert.equal(p.tasks[1].duration, 120)
  assert.equal(p.records[1].percent, 0)
  assert.equal(p.records[2].stage, 'done')
  assert.equal(p.records[3].stage, 'done')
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

test('board gates cascade through stale dates and release only after all active FS requirements are met', () => {
  const tasks = [task(1, 1, 7), task(2, 1, 2), task(3, 2, 3), task(4), task(5, 1, 8, { inactive: true }),
    task(6, 1, 9, { parent_id: id(5) }), task(7, 1, 4), task(8, 1, 5)]
  const links = [link(2, 3), link(1, 2), link(1, 4, 0), { ...link(1, 7), active: false },
    link(6, 4), link(1, 8, 2, -2 * 1440), link(7, 2, 2, 2 * 1440)]
  const blocked = waitingForPredecessors(tasks, links, day(5), false)
  assert.deepEqual([...blocked], [[id(2), ['任务1', '任务7']], [id(3), ['任务2']]])
  assert.deepEqual([...waitingForPredecessors(tasks, links, day(6), false)],
    [[id(2), ['任务1']], [id(3), ['任务2']]])
  assert.equal(waitingForPredecessors(tasks, links, day(8), false).size, 0)
})

test('board honors FS lags at the exact hour and the inclusive end of a status day', () => {
  const tasks = [task(1, 1, 5, { end_date: '2026-12-05T09:00:00' }), task(2, 5, 6)]
  const links = [link(1, 2, 2, 120)]
  assert.deepEqual(waitingForPredecessors(tasks, links, '2026-12-05T10:00:00', true).get(id(2)), ['任务1'])
  assert.equal(waitingForPredecessors(tasks, links, '2026-12-05T11:00:00', true).size, 0)
  assert.equal(waitingForPredecessors(tasks, links, day(5), false).size, 0)
})

test('a delayed predecessor cannot silently override a locked start on its successor', () => {
  const locked = task(2, 3, 4, { auto_schedule: false, constraint_type: 'muststarton', constraint_date: day(3) })
  const s = source([task(1, 1, 3), locked], [link(1, 2)])
  const p = buildStatusProposal(s, request([delay(1)]))
  assert.deepEqual(p.tasks[1], locked)
  assert.equal(p.records[1].driver?.waiting, true)
  assert.match(p.warnings[0], /任务2.*任务1.*保留/)
  assert.equal(locked.start_date, day(3))
})

test('an unchanged second review keeps the waiting reason without counting another shift', () => {
  const links = [link(1, 2), link(2, 3)]
  const s = source([task(1, 1, 2), task(2, 2, 3), task(3, 3, 5)], links)
  s.stages[id(2)] = 'closed'
  const first = buildStatusProposal(s, request([delay(1)]))
  assert.equal(first.records[1].previousStage, 'closed')
  const next = buildStatusProposal({ ...source(first.tasks, links), stages: first.stages }, request([]))
  assert.deepEqual(next.tasks, first.tasks)
  assert.equal(next.summary.shifted, 0)
  assert.equal(next.summary.unfinished, 2)
  assert.equal(next.summary.deferred, 2)
  assert.equal(next.summary.progress, first.summary.progress)
  assert.equal(next.summary.completed, 0)
  for (const record of next.records.slice(1)) {
    assert.equal(record.driver?.waiting, true)
    assert.equal(record.driver?.deferred, true)
    assert.equal(record.moved, false)
    assert.equal(record.beforePercent, 0)
    assert.equal(record.previousStage, undefined)
    assert.equal(record.percent, 0)
  }
})

test('a summary used as an FS predecessor waits for its unfinished children and releases together', () => {
  const tasks = [task(1, 1, 3), task(2, 1, 3, { parent_id: id(1) }), task(3, 3, 4), task(4, 4, 5)]
  const links = [link(1, 3), link(3, 4), link(1, 2)]
  const openChild = tasks.map(t => t.id === id(2) ? { ...t, end_date: day(6) } : t)
  assert.deepEqual([...waitingForPredecessors(openChild, links, day(5), false)],
    [[id(3), ['任务1']], [id(4), ['任务3']]])
  assert.equal(waitingForPredecessors(tasks, links, day(5), false).size, 0)
  const s = source(tasks, links)
  s.stages[id(3)] = 'closed'
  const p = buildStatusProposal(s, request([delay(2, 3)]))
  assert.deepEqual(p.tasks.map(t => t.end_date), [day(8), day(8), day(4), day(5)])
  assert.deepEqual(p.tasks.slice(2), s.plan.tasks.slice(2))
  assert.equal(p.summary.deferred, 2)
  assert.equal(p.summary.completed, 0)
  assert.deepEqual(p.records[2].driver?.predecessors, ['任务1'])
})

test('a crossing successor and its summary retain dates, effort and weights while blocked', () => {
  const s = source([task(1, 1, 4), task(2, 4, 9), task(3, 4, 8, { parent_id: id(2) }),
    task(4, 8, 9, { parent_id: id(2) }), task(5, 9, 10)], [link(1, 3), link(3, 4), link(2, 5)])
  const proposal = buildStatusProposal(s, request([delay(1, 4)]))
  assert.deepEqual(proposal.tasks.slice(1), s.plan.tasks.slice(1))
  assert.deepEqual(proposal.records.slice(1).map(r => r.percent), [0, 0, 0, 0])
  assert.equal(proposal.records[2].beforePercent, 25)
  assert.equal(proposal.records[1].beforePercent, 20)
  assert.equal(proposal.summary.progress, 29)
  assert.equal(proposal.summary.shifted, 0)
  assert.equal(proposal.warnings.length, 1)
})

test('a dependency cycle involving the delayed branch cannot commit a partial correction', () => {
  const s = source([task(1, 1, 3), task(2, 3, 4), task(3, 4, 5)], [link(1, 2), link(2, 3), link(3, 2)])
  const previous = structuredClone(s)
  assert.throws(() => buildStatusProposal(s, request([delay(1)])), /循环依赖/)
  assert.deepEqual(s, previous)
})

test('switching a version to manual uses reported progress and its own stages, including on retry', () => {
  const s = source([task(1,1,2,{percent_done:100}),task(2,3,9,{percent_done:35})])
  s.stages = { [id(1)]: 'open', [id(2)]: 'done' }
  s.manualStages = { [id(1)]: 'closed', [id(2)]: 'in_progress' }
  const manual = request([done(1)], {progressMode:'manual'})
  const p = buildStatusProposal(s, manual)
  assert.deepEqual(p.records.map(r=>[r.stage,r.percent]),[['closed',100],['in_progress',35]])
  assert.equal(p.summary.completed,1)
  assert.equal(p.summary.mode,'manual')
  assert.deepEqual(reusableChecks(s,manual,{...s,manualStages:{}},'manual'),[])
  assert.deepEqual(reusableChecks(s,manual,s,'manual'),manual.checks)
  assert.equal(s.stages[id(2)],'done')
})
