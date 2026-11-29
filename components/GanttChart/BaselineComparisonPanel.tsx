'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppSelector } from '@/store/hooks'
import { baselinesEqual, compareBaselineTasks, formatBaselineDuration } from '@/lib/planBaseline'
import { toDateTimeStr } from '@/lib/clientTime'
import type { ProjectVersion, Task } from '@/types'
import PlanBaselinePanel from './PlanBaselinePanel'

export default function BaselineComparisonPanel({ projectId, versions, tasks, isMinute, readOnly, onClose, onLocate, onShowChart }: {
  projectId: string; versions: ProjectVersion[]; tasks: Task[]; isMinute: boolean; readOnly?: boolean
  onClose: () => void; onLocate: (id: string) => void; onShowChart: () => void
}) {
  const baseline = useAppSelector(s => s.project.currentProject?.plan_baseline)
  const saved = useAppSelector(s => s.draft.baseline?.planBaseline)
  const selectedIds = useAppSelector(s => s.tasks.selectedIds)
  const [settingsOpen, setSettingsOpen] = useState(!baseline)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [onlySelected, setOnlySelected] = useState(false)
  const root = useRef<HTMLElement>(null)
  const close = useRef(onClose); close.current = onClose
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    root.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close.current() }
      if (event.key === 'Tab') {
        const controls = [...(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary') ?? [])]
          .filter(el => el.getClientRects().length)
        if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus() }
        else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus() }
      }
    }
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('keydown', key, true); if (previous?.isConnected) previous.focus() }
  }, [])
  const rows = useMemo(() => baseline ? compareBaselineTasks(tasks, baseline) : [], [tasks, baseline])
  const counts = useMemo(() => ({
    changed: rows.filter(r => !r.summary && r.change === 'changed').length,
    late: rows.filter(r => !r.summary && (r.variance?.finish ?? 0) > 0).length,
    longer: rows.filter(r => !r.summary && (r.variance?.duration ?? 0) > 0).length,
    scope: rows.filter(r => r.change === 'added' || r.change === 'removed').length,
  }), [rows])
  const shown = useMemo(() => rows.filter(row => (!onlySelected || selectedIds.includes(row.id))
    && (!query.trim() || row.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    && (filter === 'all' || (filter === 'changed' && row.change === 'changed')
      || (filter === 'late' && (row.variance?.finish ?? 0) > 0) || (filter === 'longer' && (row.variance?.duration ?? 0) > 0)
      || (filter === 'scope' && ['added', 'removed'].includes(row.change)))), [rows, onlySelected, selectedIds, query, filter])
  const formatDate = (value?: string | null) => toDateTimeStr(value)?.slice(0, isMinute ? 16 : 10).replace('T', ' ') ?? '—'
  const datePair = (base?: string | null, current?: string | null) => <div className="space-y-1 whitespace-nowrap font-mono text-xs"><div><span className="mr-2 font-sans text-gray-400">基线</span>{formatDate(base)}</div><div><span className="mr-2 font-sans text-gray-500">当前</span>{formatDate(current)}</div></div>
  const variance = (value: number | null | undefined, duration = false) => {
    if (value == null) return <span className="text-gray-400">—</span>
    if (value === 0) return <span className="text-gray-500">无偏差</span>
    return <span className={value > 0 ? 'font-medium text-red-700' : 'font-medium text-emerald-700'}>{value > 0 ? duration ? '增加 ' : '延后 ' : duration ? '缩短 ' : '提前 '}{formatBaselineDuration(Math.abs(value), isMinute)}</span>
  }
  const pending = !baselinesEqual(baseline, saved)
  return <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/30 p-3">
    <section ref={root} role="dialog" aria-modal="true" aria-label="任务基线对比" className="flex max-h-[94vh] w-[1260px] max-w-full flex-col overflow-hidden rounded-xl bg-white shadow-xl">
      <header className="shrink-0 border-b px-5 py-4">
        <div className="flex items-center justify-between gap-4"><h2 className="text-lg font-semibold">任务基线对比</h2><button onClick={onClose} aria-label="关闭任务基线对比" className="rounded px-2 py-1 text-gray-600 hover:bg-gray-100">关闭</button></div>
        <p className="mt-1 text-sm text-gray-600">{baseline ? `基线：${baseline.sourceVersionName}` : '尚未设定基线。先固定一份计划，即可查看任务日期和工期偏差。'}{pending && <span className="ml-2 text-amber-700">基线待保存</span>}</p>
        <p className="mt-1 text-xs text-gray-500">比较当前计划（含未保存修改）的开始时间、完成时间和工期。正向偏差表示延后或增加，负向偏差表示提前或缩短。</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={() => setSettingsOpen(v => !v)} aria-expanded={settingsOpen} className="rounded border px-3 py-1.5 text-sm">{readOnly ? '查看基线来源' : baseline ? '设定／更换基线' : '设定基线'}</button>
          <button disabled={!baseline} onClick={onShowChart} className="rounded border border-blue-300 bg-blue-50 px-3 py-1.5 text-sm text-blue-700 disabled:opacity-40">在甘特图中对比</button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {settingsOpen && <PlanBaselinePanel projectId={projectId} versions={versions} readOnly={readOnly} onApplied={() => { setSettingsOpen(false); setFilter('all'); setQuery('') }} />}
        {baseline && <>
          <div className="flex flex-wrap items-center gap-3 border-b p-4 text-xs text-gray-600">
            <span>普通任务：{counts.changed} 项日期／工期变化 · {counts.late} 项完成延后 · {counts.longer} 项工期增加</span><span>新增／移除：{counts.scope} 项</span>
          </div>
          <div className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <input aria-label="搜索基线对比任务" placeholder="搜索任务名称" value={query} onChange={e => setQuery(e.target.value)} className="w-48 rounded border px-2 py-1.5" />
            <select aria-label="基线对比筛选" value={filter} onChange={e => setFilter(e.target.value)} className="rounded border p-1.5">
              <option value="all">全部任务</option><option value="changed">日期或工期有变化</option><option value="late">完成延后</option><option value="longer">工期增加</option><option value="scope">新增或移除</option>
            </select>
            <label className="flex items-center gap-2"><input type="checkbox" checked={onlySelected} onChange={e => setOnlySelected(e.target.checked)} />仅所选任务（{selectedIds.length}）</label>
            <span className="text-xs text-gray-500">显示 {shown.length} / {rows.length} 项</span>
          </div>
          <div className="overflow-x-auto px-4 pb-4">
            <table className={`w-full border-collapse text-left text-xs ${isMinute ? 'min-w-[1120px]' : 'min-w-[960px]'}`}>
              <thead className="border-y bg-gray-50 text-gray-600"><tr>{['任务', '开始时间', '完成时间', '工期', '开始偏差', '完成偏差', '工期偏差'].map(title => <th key={title} className="whitespace-nowrap px-3 py-3 font-medium">{title}</th>)}</tr></thead>
              <tbody>{shown.map(row => <tr key={row.id} data-baseline-task={row.id} data-baseline-change={row.change} className="border-b align-top hover:bg-blue-50/40">
                <td className="max-w-64 px-3 py-3"><button disabled={!row.current} onClick={() => onLocate(row.id)} className="break-words text-left font-medium text-blue-700 disabled:text-gray-500">{row.name}</button>
                  <div className="mt-1 text-[11px] text-gray-500">{row.change === 'added' ? '新增任务 · 无基线' : row.change === 'removed' ? '已从当前计划移除' : row.summary ? '摘要任务' : row.current?.is_milestone ? '里程碑' : row.change === 'changed' ? '日期／工期已变化' : '日期／工期无变化'}</div></td>
                <td data-baseline-field="start" className="px-3 py-3">{datePair(row.baseline?.start_date, row.current?.start_date)}</td>
                <td data-baseline-field="finish" className="px-3 py-3">{datePair(row.baseline?.end_date, row.current?.end_date)}</td>
                <td data-baseline-field="duration" className="space-y-1 whitespace-nowrap px-3 py-3"><div><span className="mr-2 text-gray-400">基线</span>{formatBaselineDuration(row.baseline?.duration, isMinute)}</div><div><span className="mr-2 text-gray-500">当前</span>{formatBaselineDuration(row.current?.duration, isMinute)}</div></td>
                <td data-baseline-field="startVariance" className="whitespace-nowrap px-3 py-3">{variance(row.variance?.start)}</td>
                <td data-baseline-field="finishVariance" className="whitespace-nowrap px-3 py-3">{variance(row.variance?.finish)}</td>
                <td data-baseline-field="durationVariance" className="whitespace-nowrap px-3 py-3">{variance(row.variance?.duration, true)}</td>
              </tr>)}</tbody>
            </table>
            {!shown.length && <p className="p-6 text-center text-sm text-gray-500">没有符合筛选条件的任务。</p>}
          </div>
        </>}
      </div>
      <footer className="shrink-0 border-t px-5 py-3 text-xs text-gray-500">基线不会随任务编辑自动更新。新增、移除或缺少日期的任务不计算对应偏差；摘要不计入普通任务统计。</footer>
    </section>
  </div>
}
