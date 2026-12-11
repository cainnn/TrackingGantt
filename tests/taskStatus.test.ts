import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../types'
import { computeTaskStatus } from '../lib/taskStatus'
import { makeCurrentPlanBaseline, baselineVariance } from '../lib/planBaseline'
import { buildSystemPrompt } from '../lib/ai/tools'

const a = { id: 'a', project_id: 'p', name: '安装', task_code: '1', parent_id: null, assignee: null,
  start_date: '2030-01-01T09:00:00', end_date: '2030-01-01T10:00:00', duration: 60,
  duration_unit: 'minute', percent_done: 0, is_milestone: false, note: null, order_index: 0,
  is_deleted: false, deleted_at: null, created_at: '', updated_at: '' } as Task
const fixed = makeCurrentPlanBaseline([a], 'a'.repeat(64), 'b', '批准', '2030-01-01T08:00:00')
const at = (time: string) => new Date(`2030-01-01T${time}:00`)
const ctx = (tasks = [a]) => ({ allTasks: tasks, deps: [], planBaseline: fixed, isMinute: true })

test('task status ignores the previous edit field and keeps fixed-baseline delay after later versions', () => {
  const late = { ...a, end_date: '2030-01-01T10:30:00', duration: 90, baseline_end_date: '2030-01-01T10:30:00' }
  assert.equal(computeTaskStatus(late, at('09:30'), ctx([late])).status, 'late')
  assert.match(computeTaskStatus(late, at('09:30'), ctx([late])).reason, /工期比基线增加/)
  assert.equal(computeTaskStatus({ ...late, baseline_end_date: '2030-01-03' }, at('09:30'), ctx([late])).status, 'late')
  assert.equal(computeTaskStatus(late, at('11:00'), ctx([late])).status, 'late', 'completion must not hide baseline slippage')
  assert.deepEqual(baselineVariance(late, fixed), { start: 0, finish: 30, duration: 30 })
  assert.doesNotMatch(computeTaskStatus({ ...late, percent_done: 100 }, at('10:15'), ctx([late])).reason, /按状态日期已完成/,
    'stored completion from an older version must not override the extended current schedule')
})

test('no baseline and baseline-external tasks never fall back to the old task date', () => {
  const legacy = { ...a, baseline_end_date: '2029-12-01' }
  const missing = computeTaskStatus(legacy, at('09:30'), { ...ctx(), planBaseline: null })
  assert.equal(missing.status, 'started'); assert.match(missing.reason, /尚未设置固定基线/)
  const added = computeTaskStatus({ ...legacy, id: 'new' }, at('09:30'), ctx())
  assert.equal(added.status, 'started'); assert.match(added.reason, /基线外新增/)
})

test('fixed-baseline upstream evidence does not invent a duration increase or cause from static lag', () => {
  const b = { ...a, id: 'b', name: '联调', task_code: '2', start_date: '2030-01-01T10:00:00', end_date: '2030-01-01T11:00:00' }
  const base = makeCurrentPlanBaseline([a, b], 'a'.repeat(64), 'b', '批准', '2030-01-01T08:00:00')
  const changedA = { ...a, end_date: '2030-01-01T10:30:00', duration: 90 }
  const changedB = { ...b, start_date: '2030-01-01T10:30:00', end_date: '2030-01-01T11:30:00' }
  const context = { ...ctx([changedA, changedB]), planBaseline: base, deps: [{ from_task_id: 'a', to_task_id: 'b', lag: 0 }] }
  const result = computeTaskStatus(changedB, at('09:30'), context)
  assert.equal(result.status, 'pushed'); assert.match(result.reason, /安装.*晚于固定基线/)
  assert.doesNotMatch(computeTaskStatus(changedB, at('10:45'), context).reason, /自身工期/)
  const staticLag = computeTaskStatus(changedB, at('10:45'), { ...context, allTasks: [a, changedB], deps: [{ from_task_id: 'a', to_task_id: 'b', lag: 30 }] })
  assert.match(staticLag.reason, /未确定单一上游原因/)
})

test('minute precision, empty dates and independent duration changes are preserved', () => {
  const earlier = { ...a, end_date: '2030-01-01T09:59:00', duration: 59 }
  assert.equal(computeTaskStatus(earlier, at('11:00'), ctx()).status, 'ahead')
  assert.equal(computeTaskStatus({ ...a, end_date: null }, at('09:30'), ctx()).status, 'notstarted')
  assert.match(computeTaskStatus({ ...a, end_date: null }, at('09:30'), ctx()).reason, /完成时间缺失/)
  assert.deepEqual(baselineVariance({ ...a, start_date: '2030-01-01T08:30:00', duration: 90 }, fixed), { start: -30, finish: 0, duration: 30 })
})

test('AI schedule context uses the fixed baseline and includes start, finish and duration variances', () => {
  const changed = { ...a, duration: 90, baseline_end_date: '2020-01-01' }
  const prompt = buildSystemPrompt('测试', [changed], [], [], '2030-01-01T09:30:00', 0, [], true, [], '2030-01-01', fixed)
  assert.match(prompt, /baseline_start \| baseline_end \| baseline_duration \| start_delta \| finish_delta \| duration_delta/)
  assert.match(prompt, /1小时 \| 0小时 \| 0小时 \| \+0\.5小时 \| 无偏差/)
  assert.doesNotMatch(prompt, /2020-01-01/)
  const noBaseline = buildSystemPrompt('测试', [changed], [], [], null, 0, ['a'])
  assert.match(noBaseline, /尚未设置；必须明确无法判断基线偏差/)
  assert.doesNotMatch(noBaseline, /2020-01-01/)
})
