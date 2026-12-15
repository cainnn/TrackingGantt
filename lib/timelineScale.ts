/** Slider positions 0–5 are the six labelled calendar units. Keep the
 * existing intermediate day/hour widths available between the large dots. */
const stops = [
  { position: 0,    width: 0.25, unit: '年' },
  { position: 1,    width: 1,    unit: '季度' },
  { position: 2,    width: 3,    unit: '月' },
  { position: 3,    width: 7,    unit: '周' },
  { position: 3.5,  width: 14,   unit: '天' },
  { position: 4,    width: 28,   unit: '天' },
  { position: 4.25, width: 56,   unit: '天' },
  { position: 4.5,  width: 240,  unit: '小时' },
  { position: 4.75, width: 720,  unit: '小时' },
  { position: 5,    width: 1440, unit: '小时' },
] as const

export const TIMELINE_MARKS = stops.filter(stop => Number.isInteger(stop.position))
export const TIMELINE_ZOOM = stops.map(stop => stop.width)
export const MIN_TIMELINE_WIDTH = stops[0].width
export const MAX_TIMELINE_WIDTH = stops[stops.length - 1].width

export function clampTimelineZoom(width: number): number {
  return Math.max(MIN_TIMELINE_WIDTH, Math.min(MAX_TIMELINE_WIDTH, Number.isFinite(width) ? width : 28))
}

// Fit-to-plan and saved layouts may fall between two standard column widths.
export function timelineStop(width: number) {
  const w = clampTimelineZoom(width)
  return stops.findLast(stop => stop.width <= w) ?? stops[0]
}

export function timelineScale(width: number) {
  return timelineStop(width).unit
}

export function timelineWidthAt(position: number): number {
  return stops.reduce((best, stop) =>
    Math.abs(stop.position - position) < Math.abs(best.position - position) ? stop : best
  ).width
}

export function stepTimeline(width: number, direction: -1 | 1): number {
  return direction < 0
    ? stops.findLast(stop => stop.width < width)?.width ?? MIN_TIMELINE_WIDTH
    : stops.find(stop => stop.width > width)?.width ?? MAX_TIMELINE_WIDTH
}

/** Calendar intervals around the visible dates. Projecting the boundaries
 * through the chart's date conversion keeps leap days and weekends aligned. */
export function timelinePeriods(first: Date, last: Date, unit: '年' | '季度' | '月', dateToX: (date: Date) => number) {
  const step = unit === '年' ? 12 : unit === '季度' ? 3 : 1
  const periods: { x: number; end: number; year: number; label: string }[] = []
  let date = new Date(first.getFullYear(), Math.floor(first.getMonth() / step) * step, 1)
  while (date <= last) {
    const year = date.getFullYear(), month = date.getMonth()
    const next = new Date(year, month + step, 1)
    const x = dateToX(date), end = dateToX(next)
    const label = unit === '年' ? `${year}年` : unit === '季度' ? `第${month / 3 + 1}季度` : `${month + 1}月`
    if (end > x) periods.push({ x, end, year, label })
    date = next
  }
  return periods
}
