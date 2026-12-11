'use client'

import { isHourlyProject } from '../../lib/projectPrecision'
import { useEffect, useRef, useState } from 'react'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { resolveScheduleConflict, type PendingScheduleEdit } from '@/store/draftHistory'
import { toDateTimeStr } from '@/lib/clientTime'

export default function PlanningWizard() {
  const pending = useAppSelector(s => s.draft.pendingScheduleEdit)
  const isMinute = useAppSelector(s => isHourlyProject(s.project.currentProject?.time_granularity))
  const dispatch = useAppDispatch()
  return pending ? <ConflictDialog pending={pending} isMinute={isMinute} onResolve={choice => dispatch(resolveScheduleConflict(choice))} /> : null
}

function ConflictDialog({ pending, isMinute, onResolve }: {
  pending: PendingScheduleEdit; isMinute: boolean; onResolve: (choice: 'cancel' | 'keep') => void
}) {
  const [choice, setChoice] = useState<'cancel' | 'keep'>('cancel')
  const dialog = useRef<HTMLElement>(null)
  const cancelOption = useRef<HTMLInputElement>(null)
  const resolve = useRef(onResolve)
  resolve.current = onResolve
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    cancelOption.current?.focus()
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); resolve.current('cancel'); return }
      if (event.ctrlKey || event.metaKey) {
        // Background save/undo shortcuts must not bypass the pending decision.
        if (['s', 'z', 'y'].includes(event.key.toLowerCase())) { event.preventDefault(); event.stopImmediatePropagation() }
      }
      if (event.key !== 'Tab') return
      const controls = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? [])]
      const first = controls[0], last = controls.at(-1)
      if (event.shiftKey && (document.activeElement === first || !dialog.current?.contains(document.activeElement))) {
        event.preventDefault(); last?.focus()
      } else if (!event.shiftKey && (document.activeElement === last || !dialog.current?.contains(document.activeElement))) {
        event.preventDefault(); first?.focus()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => { window.removeEventListener('keydown', key, true); if (previous?.isConnected) previous.focus() }
  }, [])
  const before = new Map(pending.before.tasks.map(t => [t.id, t]))
  const after = new Map(pending.after.tasks.map(t => [t.id, t]))
  const format = (date?: string | null) => toDateTimeStr(date)?.slice(0, isMinute ? 16 : 10).replace('T', ' ') ?? '—'
  const range = (id: string, source: typeof before) => { const task = source.get(id); return task ? `${format(task.start_date)} → ${format(task.end_date)}` : '未创建' }
  const blocking = pending.conflicts.filter(i => i.severity === 'error').length
  const taskCount = new Set(pending.conflicts.map(i => i.taskId).filter(Boolean)).size
  const direct = (pending.directTaskIds ?? []).map(id => after.get(id)?.name ?? before.get(id)?.name).filter(Boolean)
  return <div className="fixed inset-0 z-[20000] flex items-center justify-center bg-black/40 p-3" data-plan-busy="true">
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="planning-wizard-title" aria-describedby="planning-wizard-description"
      className="flex max-h-[92vh] w-[780px] max-w-full flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
      <header className="border-b border-amber-200 bg-amber-50 px-5 py-4">
        <div className="flex items-center justify-between gap-4"><h2 id="planning-wizard-title" className="text-lg font-semibold text-gray-900">规划向导 · 排程冲突</h2>
          <button type="button" onClick={() => onResolve('cancel')} aria-label="关闭规划向导并取消本次操作" className="rounded px-2 py-1 text-gray-600 hover:bg-amber-100">✕</button></div>
        <p id="planning-wizard-description" className="mt-2 text-sm text-gray-700">“{pending.label}”将新增或加重 {pending.conflicts.length} 项排程问题，涉及 {taskCount} 个任务。本次操作尚未应用。</p>
        {!!direct.length && <p className="mt-1 break-words text-xs text-gray-600">本次编辑：{direct.slice(0, 5).join('、')}{direct.length > 5 ? ` 等 ${direct.length} 个任务` : ''}</p>}
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
        {pending.conflicts.map(issue => <article key={issue.id} data-planning-conflict={issue.kind} className="rounded-lg border border-gray-200 p-3 text-sm">
          <div className="mb-1 text-xs font-medium text-amber-800">{issue.severity === 'error' ? '保存前需解决' : '提醒'}{issue.differenceMinutes != null && issue.differenceMinutes > 0
            ? ` · 相差 ${isMinute ? Number((issue.differenceMinutes / 60).toFixed(3)) : Number((issue.differenceMinutes / 1440).toFixed(2))} ${isMinute ? '小时' : '天'}` : ''}</div>
          <h3 className="font-semibold text-gray-900">{issue.message}</h3>
          <p className="mt-2 break-words text-gray-700">{issue.cause}</p>
          <p className="mt-1 break-words text-xs leading-5 text-gray-500">{issue.detail}</p>
          {after.has(issue.taskId) && <dl className="mt-2 grid grid-cols-[5rem_1fr] gap-y-1 rounded bg-gray-50 p-2 text-xs">
            <dt className="text-gray-500">操作前日期</dt><dd>{range(issue.taskId, before)}</dd>
            <dt className="text-gray-500">拟应用日期</dt><dd>{range(issue.taskId, after)}</dd>
          </dl>}
          <p className="mt-2 text-xs leading-5 text-blue-800">处理建议：{issue.suggestion}</p>
        </article>)}
      </div>
      {/* A form here would implicitly submit on the same Enter key that opened
          the wizard from a grid editor. Confirmation must be a separate action. */}
      <div className="space-y-3 border-t bg-gray-50 px-5 py-4 text-sm">
        <fieldset className="space-y-2"><legend className="sr-only">选择处理方式</legend>
          <label className="flex cursor-pointer items-start gap-2"><input ref={cancelOption} type="radio" name="schedule-choice" value="cancel" checked={choice === 'cancel'} onChange={() => setChoice('cancel')} className="mt-1" />
            <span>取消本次操作，避免冲突<span className="ml-2 text-xs text-gray-500">（保留此前的草稿修改）</span></span></label>
          <label className="flex cursor-pointer items-start gap-2"><input type="radio" name="schedule-choice" value="keep" checked={choice === 'keep'} onChange={() => setChoice('keep')} className="mt-1" />
            <span>继续，保留到草稿<span className="ml-2 text-xs text-gray-500">（可整步撤销）</span></span></label>
        </fieldset>
        <p className="text-xs text-gray-500">{blocking ? '仍有冲突时不能保存；保留后可通过“排程检查”定位并修改任务。' : '这些提醒不阻止保存；手动任务日期由你决定，系统不会自动调整。'}</p>
        <div className="flex justify-end gap-2"><button type="button" onClick={() => onResolve('cancel')} className="rounded border border-gray-300 bg-white px-4 py-2 hover:bg-gray-100">取消操作</button>
          <button type="button" onClick={() => onResolve(choice)} className="rounded bg-blue-600 px-5 py-2 text-white hover:bg-blue-700">确定</button></div>
      </div>
    </section>
  </div>
}
