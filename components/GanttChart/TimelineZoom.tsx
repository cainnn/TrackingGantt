'use client'

import type { KeyboardEvent } from 'react'
import WorkspaceIcon from '@/components/WorkspaceIcon'
import { MAX_TIMELINE_WIDTH, MIN_TIMELINE_WIDTH, TIMELINE_MARKS, stepTimeline, timelineStop, timelineWidthAt } from '@/lib/timelineScale'

const units = TIMELINE_MARKS.map(mark => mark.unit).join('、')
const max = TIMELINE_MARKS.length - 1

export default function TimelineZoom({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const current = timelineStop(width)
  function handleKey(e: KeyboardEvent<HTMLInputElement>) {
    let next: number
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowDown': next = stepTimeline(width, -1); break
      case 'ArrowRight': case 'ArrowUp': next = stepTimeline(width, 1); break
      case 'PageDown': next = timelineWidthAt(Math.ceil(current.position) - 1); break
      case 'PageUp': next = timelineWidthAt(Math.floor(current.position) + 1); break
      case 'Home': next = MIN_TIMELINE_WIDTH; break
      case 'End': next = MAX_TIMELINE_WIDTH; break
      default: return
    }
    e.preventDefault()
    e.stopPropagation()
    if (next !== width) onChange(next)
  }
  return (
    <div className="timeline-zoom" role="group" aria-label="时间轴缩放控件">
      <button type="button" aria-label="缩小时间轴" title="缩小时间轴" disabled={width <= MIN_TIMELINE_WIDTH}
        onClick={() => onChange(stepTimeline(width, -1))}>
        <svg viewBox="0 0 16 16" width="14" height="14" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" aria-hidden="true"><path d="M3 8h10"/></svg>
      </button>
      <span className="timeline-slider">
        <span className="timeline-stops" aria-hidden="true">
          {TIMELINE_MARKS.map(mark => <i key={mark.unit} data-time-mark={mark.unit}
            style={{ left: `${100 * mark.position / max}%` }} />)}
        </span>
        <input type="range" aria-label="时间轴缩放" aria-valuetext={current.unit}
          aria-description={`${units}。方向键微调，Page Up、Page Down 切换主刻度。`}
          title={`${units}。点按或拖动吸附到最近的刻度，使用两侧按钮微调。`}
          min={0} max={max} step="any" value={current.position} onKeyDown={handleKey}
          onChange={event => onChange(timelineWidthAt(Math.round(event.currentTarget.valueAsNumber)))} />
      </span>
      <button type="button" aria-label="放大时间轴" title="放大时间轴" disabled={width >= MAX_TIMELINE_WIDTH}
        onClick={() => onChange(stepTimeline(width, 1))}><WorkspaceIcon name="plus" size={14} /></button>
      <span className="timeline-scale">{current.unit}</span>
    </div>
  )
}
