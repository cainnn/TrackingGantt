import test from 'node:test'
import assert from 'node:assert/strict'
import { TIMELINE_MARKS, TIMELINE_ZOOM, clampTimelineZoom, timelinePeriods, timelineScale, timelineStop, timelineWidthAt, stepTimeline } from '../lib/timelineScale'
import { civilDayNumber } from '../lib/ganttDayAxis'

test('six evenly spaced time units and the existing fine widths snap in both directions', () => {
  assert.deepEqual(TIMELINE_MARKS.map(t => t.unit), ['年', '季度', '月', '周', '天', '小时'])
  assert.deepEqual(TIMELINE_MARKS.map(t => t.position), [0, 1, 2, 3, 4, 5])
  assert.deepEqual(TIMELINE_ZOOM, [0.25, 1, 3, 7, 14, 28, 56, 240, 720, 1440])
  for (const [i, width] of TIMELINE_ZOOM.entries()) {
    assert.equal(timelineWidthAt(timelineStop(width).position), width)
    assert.equal(stepTimeline(width, 1), TIMELINE_ZOOM[i + 1] ?? 1440)
    assert.equal(stepTimeline(width, -1), TIMELINE_ZOOM[i - 1] ?? 0.25)
  }
  assert.equal(timelineWidthAt(-1), 0.25)
  assert.equal(timelineWidthAt(10), 1440)
  assert.equal(timelineWidthAt(0.75), 1)
  assert.equal(timelineWidthAt(2.2), 3)
})

test('fitted timelines identify the displayed unit without changing the stored width', () => {
  for (const [width, unit] of [[0.4, '年'], [1.4, '季度'], [6.9, '月'], [13.9, '周'], [85, '天'], [330, '小时']] as const) {
    assert.equal(clampTimelineZoom(width), width)
    assert.equal(timelineScale(width), unit)
  }
  assert.equal(clampTimelineZoom(0.1), 0.25)
  assert.equal(clampTimelineZoom(2880), 1440)
  assert.equal(clampTimelineZoom(NaN), 28)
  assert.equal(stepTimeline(5, 1), 7)
  assert.equal(stepTimeline(5, -1), 3)
})

test('year, quarter and month boundaries include leap days and cross New Year without drift', () => {
  const first = new Date(2023, 11, 20), last = new Date(2024, 6, 1)
  const quarters = timelinePeriods(first, last, '季度', civilDayNumber)
  assert.deepEqual(quarters.map(p => [p.year, p.label, p.end - p.x]), [
    [2023, '第4季度', 92], [2024, '第1季度', 91], [2024, '第2季度', 91], [2024, '第3季度', 92],
  ])
  assert.equal(quarters[0].end, civilDayNumber(new Date(2024, 0, 1)))
  for (const [i, period] of quarters.entries()) if (i) assert.equal(period.x, quarters[i - 1].end)
  const years = timelinePeriods(first, last, '年', civilDayNumber)
  assert.deepEqual(years.map(p => [p.label, p.end - p.x]), [['2023年',365], ['2024年',366]])
  const months = timelinePeriods(first, last, '月', civilDayNumber)
  assert.deepEqual(months.map(p => p.label), ['12月','1月','2月','3月','4月','5月','6月','7月'])
  assert.equal(months[2].end - months[2].x, 29)
})
