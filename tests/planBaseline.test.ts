import test from 'node:test'
import assert from 'node:assert/strict'
import { configureStore } from '@reduxjs/toolkit'
import type { Task, Project } from '../types'
import { makePlanBaseline, makeCurrentPlanBaseline, baselinesEqual, baselineVariance, compareBaselineTasks, taskScheduleVariance, formatBaselineDuration } from '../lib/planBaseline'
import { findPlanSaveConflicts, findPlanSaveMismatches } from '../lib/planSaveVerification'
import { rootReducer, createDraftMiddleware, initializeDraft, snapshotDraft, undoDraft, redoDraft, beginDraftSave, finishDraftSave, hasDraftChanges } from '../store/draftHistory'
import { setCurrentProject, setPlanBaseline } from '../store/slices/projectSlice'
import { setTasks } from '../store/slices/tasksSlice'

const task = { id: 'task', project_id: 'p', name: 'A', task_code: '1', parent_id: null, assignee: null,
  start_date: '2030-01-01T09:00:00', end_date: '2030-01-01T10:00:00', duration: 60, duration_unit: 'minute',
  percent_done: 0, is_milestone: false, note: null, order_index: 0, is_deleted: false, deleted_at: null, created_at: '', updated_at: '' } as Task
const version = { id: 'v1', name: '批准计划', created_at: '2030-01-01T12:00:00Z', snapshot: { tasks: [task] } }
const baseline = makePlanBaseline(version, 'b1', '初次批准')
const plan = { tasks: [task], dependencies: [], lines: [], statusDate: null, planningStatus: 'draft' as const, planBaseline: null }

test('a fixed baseline is an independent projection, unaffected by same-date version replacement', () => {
  const source = structuredClone(version), fixed = makePlanBaseline(source, 'b1', ' 初次批准 ')
  source.snapshot.tasks[0].end_date = '2030-01-02T10:00:00'
  source.name = '重新确认'
  assert.equal(fixed.tasks[0].end_date, task.end_date)
  assert.equal(fixed.sourceVersionName, '批准计划')
  assert.equal(fixed.reason, '初次批准')
  assert.ok(baselinesEqual(fixed, baseline))
  assert.equal(baselinesEqual(null, baseline), false)
})

test('variance uses stable task IDs and signed minute values; new tasks have no fictitious baseline', () => {
  assert.deepEqual(baselineVariance({ ...task, name: '改名', start_date: '2030-01-01T09:15:00', end_date: '2030-01-01T09:45:00', duration: 30 }, baseline), { start: 15, finish: -15, duration: -30 })
  assert.equal(baselineVariance({ ...task, id: 'new' }, baseline), null)
  assert.equal(baselineVariance(task, null), null)
})

test('baseline changes participate in preflight conflicts and authoritative readback', () => {
  const selected = { ...plan, planBaseline: baseline }
  assert.ok(findPlanSaveMismatches(selected, plan).some(s => s.includes('固定基线')))
  assert.deepEqual(findPlanSaveMismatches(selected, structuredClone(selected)), [])
  const remote = { ...plan, planBaseline: { ...baseline, id: 'someone-else', reason: '另一个会话' } }
  assert.ok(findPlanSaveConflicts(plan, remote, selected).some(s => s.includes('固定基线')))
  assert.deepEqual(findPlanSaveConflicts(plan, selected, selected), [])
})

test('baseline selection is undoable, preserves dates, and retains a newer selection made during saving', async () => {
  const store = configureStore({ reducer: rootReducer, middleware: g => g().concat(createDraftMiddleware()) })
  store.dispatch(setCurrentProject({ id: 'p', planning_status: 'draft' } as Project))
  store.dispatch(setTasks({ tasks: [task], dependencies: [] }))
  store.dispatch(initializeDraft({ projectId: 'p', baseline: { ...plan, descriptions: {} } }))
  store.dispatch(setPlanBaseline({ projectId: 'p', baseline }))
  await Promise.resolve()
  assert.equal(hasDraftChanges(store.getState()), true)
  assert.equal(store.getState().draft.past.length, 1)
  store.dispatch(undoDraft()); assert.equal(store.getState().project.currentProject?.plan_baseline, null)
  store.dispatch(redoDraft()); assert.ok(baselinesEqual(store.getState().project.currentProject?.plan_baseline, baseline))
  const submitted = snapshotDraft(store.getState())
  store.dispatch(beginDraftSave())
  const newer = { ...baseline, id: 'b2', reason: '重新批准' }
  store.dispatch(setPlanBaseline({ projectId: 'p', baseline: newer }))
  await Promise.resolve()
  store.dispatch(finishDraftSave(submitted))
  assert.ok(baselinesEqual(store.getState().draft.baseline?.planBaseline, baseline))
  assert.ok(baselinesEqual(store.getState().project.currentProject?.plan_baseline, newer))
  assert.equal(hasDraftChanges(store.getState()), true)
  assert.deepEqual(store.getState().tasks.tasks, [task])
  store.dispatch(undoDraft())
  assert.ok(baselinesEqual(store.getState().project.currentProject?.plan_baseline, baseline))
  assert.equal(hasDraftChanges(store.getState()), false)
})

test('a current-plan baseline freezes persisted dates without requiring a history version', () => {
  const source = [structuredClone(task), { ...task, id: 'deleted', is_deleted: true }]
  const pinned = makeCurrentPlanBaseline(source, 'a'.repeat(64), 'current-baseline', ' 初始批准 ', '2030-01-01T12:00:00')
  assert.equal(pinned.sourceKind, 'current')
  assert.equal(pinned.sourceVersionId, null)
  assert.equal(pinned.sourceRevision, 'a'.repeat(64))
  assert.equal(pinned.reason, '初始批准')
  assert.equal(pinned.tasks.length, 1)
  source[0].duration = 120
  source[0].start_date = '2030-01-02T09:00:00'
  assert.equal(pinned.tasks[0].duration, 60)
  assert.equal(pinned.tasks[0].start_date, task.start_date)
  assert.equal(baselinesEqual(pinned, { ...pinned, sourceRevision: 'b'.repeat(64) }), false)
  assert.equal(baselinesEqual(baseline, { ...baseline, sourceKind: 'version' }), true)
})

test('comparison keeps added and removed tasks separate and matches renamed tasks by ID', () => {
  const pinned = { ...baseline, tasks: [...baseline.tasks, { ...task, id: 'removed', name: '旧任务' }] }
  const rows = compareBaselineTasks([{ ...task, name: '改名' }, { ...task, id: 'new', name: task.name }, { ...task, id: 'removed', is_deleted: true }], pinned)
  assert.deepEqual(rows.map(r => [r.id, r.change]), [['task', 'unchanged'], ['new', 'added'], ['removed', 'removed']])
  assert.equal(rows[0].name, '改名')
  assert.equal(rows[1].variance, null)
  assert.equal(rows[2].current, null)
  assert.equal(rows[2].baseline?.start_date, task.start_date)
})

test('duration variance is independent from finish variance; moving both endpoints keeps duration unchanged', () => {
  const longer = { ...task, start_date: '2030-01-01T08:00:00', duration: 120 }
  const row = compareBaselineTasks([longer], baseline)[0]
  assert.equal(row.change, 'changed')
  assert.deepEqual(row.variance, { start: -60, finish: 0, duration: 60 })
  assert.deepEqual(taskScheduleVariance({ ...task, start_date: '2030-01-01T10:00:00', end_date: '2030-01-01T11:00:00' }, task), { start: 60, finish: 60, duration: 0 })
})

test('missing values stay unknown, milestone zero is real, and summaries are identified', () => {
  const child = { ...task, id: 'child', parent_id: task.id }
  const row = compareBaselineTasks([{ ...task, start_date: null, duration: null }, child], baseline)[0]
  assert.equal(row.summary, true)
  assert.deepEqual(row.variance, { start: null, finish: 0, duration: null })
  assert.equal(row.change, 'changed')
  const milestone = { ...task, end_date: task.start_date, duration: 0, is_milestone: true }
  const fixed = makeCurrentPlanBaseline([milestone], 'a'.repeat(64), 'b', '批准', '2030-01-01T12:00:00')
  assert.deepEqual(compareBaselineTasks([milestone], fixed)[0].variance, { start: 0, finish: 0, duration: 0 })
})

test('calendar-day baseline variance does not gain or lose an hour across DST', () => {
  const before = { ...task, start_date: '2026-03-07T00:00:00', end_date: '2026-03-08T00:00:00', duration: 1440 }
  const after = { ...before, start_date: '2026-03-09T00:00:00', end_date: '2026-03-10T00:00:00' }
  assert.deepEqual(taskScheduleVariance(after, before), { start: 2880, finish: 2880, duration: 0 })
  assert.equal(formatBaselineDuration(2880, false, true), '+2天')
  assert.equal(formatBaselineDuration(-15, true, true), '-0.25小时')
  assert.equal(formatBaselineDuration(720, false), '0.5天')
  assert.equal(formatBaselineDuration(0, false), '0天')
  assert.equal(formatBaselineDuration(null, true), '—')
})
