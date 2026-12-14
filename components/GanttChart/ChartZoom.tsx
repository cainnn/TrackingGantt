'use client'

import { CHART_ZOOM } from '@/lib/ganttView'

export default function ChartZoom({ percent = CHART_ZOOM.normal, onChange }: {
  percent?: number; onChange: (percent: number) => void
}) {
  return <div className="chart-zoom" role="group" aria-label="整图缩放"
    onMouseDown={event => {
      // Keep an in-progress cell edit open when zooming with the mouse.
      if (document.activeElement?.closest('[data-gantt-grid]')) event.preventDefault()
    }}>
    <span>整图缩放</span>
    <button type="button" aria-label="缩小甘特图" title="缩小整个甘特图" disabled={percent <= CHART_ZOOM.min}
      onClick={() => onChange(percent - CHART_ZOOM.step)}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M2.5 8h11" /></svg>
    </button>
    <button type="button" data-chart-zoom-reset aria-label={`当前 ${percent}%，恢复甘特图至 100%`} title="恢复原始大小（100%）"
      onClick={() => onChange(CHART_ZOOM.normal)}>
      <span aria-live="polite">{percent}%</span>
    </button>
    <button type="button" aria-label="放大甘特图" title="放大整个甘特图" disabled={percent >= CHART_ZOOM.max}
      onClick={() => onChange(percent + CHART_ZOOM.step)}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M2.5 8h11M8 2.5v11" /></svg>
    </button>
  </div>
}
