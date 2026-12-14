'use client'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'

import { isHourlyProject } from '../../lib/projectPrecision'
import { useMemo, useState } from 'react'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { labelDraftStep } from '@/store/draftHistory'
import { updateTasks, markDirty, setEditDescription } from '@/store/slices/tasksSlice'
import { buildBulkEdit, selectedTreeIds } from '@/lib/clientBulkEdit'
import { toDateTimeStr } from '@/lib/clientTime'

export default function BulkEditPanel({ onClose }: { onClose: () => void }) {
  const scheduleOptions = useScheduleOptions()
  const dispatch = useAppDispatch()
  const { tasks, dependencies, selectedIds } = useAppSelector(s => s.tasks)
  const project = useAppSelector(s => s.project.currentProject)
  const isMinute = isHourlyProject(project?.time_granularity)
  const [schedule, setSchedule] = useState('keep')
  const [shift, setShift] = useState('0')
  const [error, setError] = useState('')
  const count = useMemo(() => selectedTreeIds(tasks, selectedIds).size, [tasks, selectedIds])
  const apply = () => {
    try {
      if (!Number.isInteger(Number(shift))) throw new Error('移动量须为整数')
      const today = toDateTimeStr(new Date())!.slice(0, 13) + ':00:00'
      const anchor = [isMinute ? today : `${today.slice(0, 10)}T00:00:00`, project?.status_date ?? '', project?.start_date ?? ''].sort().at(-1)!
      const updates = buildBulkEdit(tasks, dependencies, selectedIds, {
        ...(schedule !== 'keep' ? { autoSchedule: schedule === 'auto' } : {}),
        shiftMinutes: Number(shift) * (isMinute ? 60 : 1440),
      }, isMinute, anchor, undefined, scheduleOptions)
      dispatch(labelDraftStep({ label: '批量修改任务', directTaskIds: [...selectedTreeIds(tasks, selectedIds)] }))
      dispatch(updateTasks(updates))
      dispatch(markDirty(updates.map(t => t.id)))
      for (const id of selectedIds) dispatch(setEditDescription({ taskId: id, description: '批量修改排程或日期' }))
      onClose()
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }
  return <div role="dialog" aria-modal="true" aria-label="批量修改任务" className="fixed inset-0 z-[9000] bg-black/40 flex items-center justify-center">
    <div className="bg-white rounded-lg shadow-xl p-5 w-[420px] space-y-4 text-sm">
      <h2 className="font-semibold">批量修改 {count} 个任务</h2>
      <p className="text-xs text-gray-500">包含所选摘要下的子任务，应用后可整步撤销。</p>
      <label className="flex gap-2 items-center">排程模式<select aria-label="批量排程模式" value={schedule} onChange={e => setSchedule(e.target.value)} className="border rounded p-1"><option value="keep">保持原值</option><option value="auto">自动</option><option value="manual">手动</option></select></label>
      <label className="flex gap-2 items-center">整体移动<input aria-label="批量移动量" type="number" step="1" className="border rounded px-2 py-1 w-24" value={shift} onChange={e => setShift(e.target.value)} />{isMinute ? '小时' : '天'}</label>
      <p className="text-xs text-gray-500">正数后移、负数前移。移动的普通任务会切换为手动排程，依赖关系保留。</p>
      {error && <p role="alert" className="text-red-600">{error}</p>}
      <div className="flex justify-end gap-3"><button onClick={onClose}>取消</button><button disabled={schedule === 'keep' && !Number(shift)} onClick={apply} className="bg-blue-600 text-white rounded px-3 py-2 disabled:opacity-40">应用到草稿</button></div>
    </div>
  </div>
}
