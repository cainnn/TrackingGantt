'use client'

import type { PlanBaseline, Task } from '@/types'
import { baselineVariance, formatBaselineDuration } from '@/lib/planBaseline'
import { toDateTimeStr } from '@/lib/clientTime'

/** Baseline variance stays distinct from the before/after audit of an edit. */
export default function TaskBaselineSummary({ task, baseline, isMinute }: {
  task?: Task; baseline?: PlanBaseline | null; isMinute: boolean
}) {
  const original = baseline?.tasks.find(t => t.id === task?.id)
  const variance = task ? baselineVariance(task, baseline) : null
  const date = (value?: string | null) => {
    const normalized = toDateTimeStr(value)
    return normalized ? isMinute ? normalized.slice(0, 16).replace('T', ' ') : normalized.slice(0, 10) : '—'
  }
  return <div data-task-baseline-summary={task?.id} className="rounded border border-blue-100 bg-white p-2 text-[11px]">
    <p className="mb-1 font-medium text-blue-800">固定基线偏差</p>
    {!baseline ? <p className="text-gray-500">尚未设置固定基线，无法判断偏差。</p>
      : !task ? <p className="text-gray-500">任务已删除，无当前排程可比较；固定基线保留原记录。</p>
      : !original ? <p className="text-gray-500">基线外新增任务，无可比较的基线日期和工期。</p>
      : <table className="w-full text-left tabular-nums"><thead className="text-gray-500"><tr><th>项目</th><th>基线</th><th>修改后</th><th>偏差</th></tr></thead>
        <tbody>
          <tr><th className="font-normal">开始</th><td>{date(original.start_date)}</td><td>{date(task.start_date)}</td><td>{formatBaselineDuration(variance?.start ?? null, isMinute, true)}</td></tr>
          <tr><th className="font-normal">完成</th><td>{date(original.end_date)}</td><td>{date(task.end_date)}</td><td>{formatBaselineDuration(variance?.finish ?? null, isMinute, true)}</td></tr>
          <tr><th className="font-normal">工期</th><td>{formatBaselineDuration(original.duration, isMinute)}</td><td>{formatBaselineDuration(task.duration, isMinute)}</td><td>{formatBaselineDuration(variance?.duration ?? null, isMinute, true)}</td></tr>
        </tbody>
      </table>}
  </div>
}
