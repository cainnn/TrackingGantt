import test from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '../types'
import { fullWeek, projectSettings } from '../lib/projectSettings'
import { computeProjectProgressPercent, computeSummaryProgressMap, computeTaskProgress } from '../lib/projectProgress'
import { civilTime, durationValue, movedWork, parseWorkDuration, spanForWork, taskWorkMinutes, workdayCount, workdayMinutes, workingMinutes } from '../lib/workCalendar'
import { scheduleMinute } from '../lib/scheduleAnalysis'

const calendar = { ...fullWeek(), weekdays: [1, 2, 3, 4, 5], startHour: 9, endHour: 18, breakStart: 12, breakEnd: 13 }
const exception = { ...calendar, exceptions: [{ date: '2026-12-12', working: true }, { date: '2026-12-14', working: false }] }
const settings = { ...projectSettings(), calendar }
const start = '2026-12-11T00:00:00' // Friday
test('automatic progress pauses during weekends, holidays and breaks, while actual progress stays manual', () => {
  const t = { id:'task', parent_id:'group', percent_done:73, ...spanForWork(start, 960, calendar, false) } as Task
  const tasks = [{id:'group'} as Task, t]
  for (const date of ['2026-12-12','2026-12-13','2026-12-14']) {
    assert.equal(computeTaskProgress(t, date, 'auto', settings), 50)
    assert.equal(computeProjectProgressPercent(tasks, date, 'auto', settings), 50)
    assert.equal(computeSummaryProgressMap(tasks, date, 'auto', settings).get('group'), 50)
  }
  assert.equal(computeTaskProgress(t, '2026-12-12', 'manual', settings), 73)
  assert.equal(computeTaskProgress(t, '2026-12-12', 'auto', null), 25)
  const partial = { ...t, ...spanForWork('2026-12-11T11:00', 240, calendar, true) }
  for (const at of ['12:00','12:30','13:00']) assert.equal(computeTaskProgress(partial,'2026-12-11T'+at,'auto',settings),25)
  assert.equal(computeTaskProgress(partial,'2026-12-11T16:00','auto',settings),100)
  const holiday = { ...settings, calendar:{ ...calendar, exceptions:[{ date:'2026-12-14', working:false }] } }
  const later = { ...t, ...spanForWork(start, 960, holiday.calendar, false) }
  assert.equal(computeTaskProgress(later,'2026-12-15','auto',holiday),50)
})

test('day plans retain exclusive, midnight ends and skip rest days in both directions', () => {
  const span = spanForWork(start, 960, calendar, false)!
  assert.deepEqual(span, { start_date: start, end_date: '2026-12-15T00:00:00', duration: 4 * 1440 })
  assert.deepEqual(spanForWork(span.end_date, 960, calendar, false, true), span)
  assert.equal(taskWorkMinutes(span, calendar), 960)
  assert.equal(durationValue(span, settings), '2')
  assert.equal(spanForWork('2026-12-12', 0, calendar, false)?.start_date, '2026-12-14T00:00:00')
  assert.equal(spanForWork(start, 960, exception, false)?.end_date, '2026-12-13T00:00:00')
  assert.equal(spanForWork('2026-12-13', 480, exception, false)?.start_date, '2026-12-15T00:00:00')
  assert.equal(movedWork({ ...span, duration: 4 * 1440 }, fullWeek(), calendar, false), 4 * 480)
  assert.equal(workdayMinutes(calendar), 480)
  assert.equal(workdayCount(exception, scheduleMinute(start)! / 1440, scheduleMinute(start)! / 1440 + 3), 2)
})
test('hourly schedules skip breaks, exact closing times, weekends, and DST jumps', () => {
  const span = spanForWork('2026-12-11T11:00', 7 * 60, calendar, true)!
  assert.equal(span.end_date, '2026-12-14T10:00:00')
  assert.equal(taskWorkMinutes(span, calendar), 420)
  assert.deepEqual(spanForWork(span.end_date, 420, calendar, true, true), span)
  assert.equal(spanForWork('2026-12-11T12:00', 60, calendar, true)?.start_date, '2026-12-11T13:00:00')
  assert.equal(spanForWork('2026-12-11T18:00', 60, calendar, true)?.start_date, '2026-12-14T09:00:00')
  assert.equal(spanForWork('2026-03-08T00:00', 24 * 60, fullWeek(), true)?.end_date, '2026-03-09T00:00:00')
  assert.equal(spanForWork('2026-11-01', 24 * 60, fullWeek(), true)?.duration, 1440)
  assert.equal(spanForWork('2026-02-30', 480, calendar, false), null)
  assert.equal(spanForWork(start, Number.MAX_SAFE_INTEGER, calendar, true), null)
})
test('hour, day, week and month editing respects project precision and round trips', () => {
  const hour = { ...settings, durationStep: 'hour' } as const
  assert.equal(parseWorkDuration('7', hour, false), null)
  assert.equal(parseWorkDuration('8', hour, false), 480)
  assert.equal(parseWorkDuration('7.5', hour, true), null)
  assert.equal(parseWorkDuration('0.25', settings, true), 120)
  assert.equal(parseWorkDuration('1', { ...settings, durationStep: 'week' }, false), 2400)
  assert.equal(parseWorkDuration('1', { ...settings, durationStep: 'month' }, false), 9600)
  const long = { ...projectSettings(), durationStep: 'month' } as const
  const text = durationValue(spanForWork(start, 1440, fullWeek(), false)!, long)
  assert.equal(parseWorkDuration(text, long, false), 1440)
})
test('long and short spans across exceptions round trip without drifting one shift', () => {
  for (const c of [calendar, exception, fullWeek()]) for (const hourly of [true, false]) {
    for (let i = 1; i < 150; i += 3) {
      const minutes = (hourly ? 60 : workdayMinutes(c)) * i
      const span = spanForWork(civilTime(scheduleMinute(start)! - i * 1440), minutes, c, hourly)!
      assert.equal(workingMinutes(c, scheduleMinute(span.start_date)!, scheduleMinute(span.end_date)!), minutes)
      assert.deepEqual(spanForWork(span.end_date, minutes, c, hourly, true), span)
    }
  }
})
test('progress can average leaf tasks or weight by working time, excluding parent totals', () => {
  const tasks = [{ id: 'root' }, { id: 'sub', parent_id: 'root' },
    ...[4, 1, 1, 1, 1].map((days, i) => ({ ...spanForWork(start, days * 480, calendar, false),
      id: String(i), parent_id: i < 2 ? 'sub' : 'root', percent_done: i === 0 ? 100 : 0 }))] as Task[]
  const byCount = { ...settings, progressWeight: 'count' } as const
  assert.equal(computeProjectProgressPercent(tasks, null, 'manual', settings), 50)
  assert.equal(computeProjectProgressPercent(tasks, null, 'manual', byCount), 20)
  assert.equal(computeSummaryProgressMap(tasks, null, 'manual', settings).get('root'), 50)
  assert.equal(computeSummaryProgressMap(tasks, null, 'manual', byCount).get('sub'), 50)
  assert.equal(computeSummaryProgressMap(tasks, null, 'manual', byCount).get('root'), 20)
})
