import { useId } from 'react'
import type { ScheduleAnalysis } from '@/lib/scheduleAnalysis'

export function CriticalPathIcon({ size = 17 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
    <rect x="1" y="1" width="5" height="5" rx=".7" />
    <rect x="11" y="4" width="5" height="5" rx=".7" />
    <rect x="11" y="12" width="5" height="5" rx=".7" />
    <path d="M3.5 6v8.5H11M3.5 6.5H11" />
  </svg>
}

export default function CriticalPathButton({ active, analysis, onToggle }: {
  active: boolean
  analysis?: ScheduleAnalysis | null
  onToggle: () => void
}) {
  const hint = useId()
  const count = analysis?.criticalTasks.size ?? 0
  const warning = active && analysis?.warnings.length
  return <button type="button" data-critical-toggle="" className="gantt-critical-toggle"
    aria-pressed={active} aria-label="关键路径" aria-describedby={hint} onClick={onToggle}>
    <CriticalPathIcon />
    {!!warning && <span className="critical-path-warning" aria-hidden="true" />}
    <span role="tooltip" id={hint} className="critical-path-hint">
      <strong>{active ? '关键路径 · 全项目 ' + count + ' 项关键任务' : '显示关键路径'}</strong>
      {active && !count ? '当前计划未识别出关键任务。请核对任务日期、依赖和项目结束日期。' : '用红色标记影响完工日期的任务。修改工期或依赖后，关键路径会自动更新。'}
      {!!warning && <span>{analysis?.warnings[0]} 可在「更多工具」中检查排程。</span>}
      <span>点击任务名称旁的「＋」可查看总时差和自由时差。</span>
    </span>
  </button>
}
