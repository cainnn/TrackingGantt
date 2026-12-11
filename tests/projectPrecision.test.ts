import test from 'node:test'
import assert from 'node:assert/strict'
import { projectGranularity, invalidScheduleField } from '../lib/projectPrecision'

test('old minute identifiers open as hourly projects', () => {
  for (const unit of ['minute', 'hour']) assert.equal(projectGranularity(unit), 'hour')
  assert.equal(projectGranularity('day'), 'day')
  assert.equal(projectGranularity(null), 'day')
})

test('hourly scheduling accepts signed whole-hour lag and zero-duration milestones', () => {
  assert.equal(invalidScheduleField({ lag: -60, duration: 0, start_date: '2030-01-01T10:00' }), null)
  for (const field of ['start_date', 'end_date', 'constraint_date', 'deadline', 'status_date']) {
    assert.ok(invalidScheduleField({ [field]: '2030-01-01T10:30' }))
    assert.ok(invalidScheduleField({ [field]: '2030-01-01T10:00:01' }))
  }
  assert.ok(invalidScheduleField({ duration: 45 }))
  assert.ok(invalidScheduleField({ lag: -30 }))
})

test('resaving unrelated fields preserves a legacy schedule exactly', () => {
  const previous = { start_date: '2030-01-01T10:15:00', duration: 75, lag: -30 }
  assert.equal(invalidScheduleField({ ...previous, start_date: '2030-01-01 10:15', name: '新名称' }, previous), null)
  assert.ok(invalidScheduleField({ start_date: '2030-01-01T11:15' }, previous))
  assert.equal(invalidScheduleField({ start_date: '2030-01-01T11:00', duration: 60, lag: -60 }, previous), null)
})
