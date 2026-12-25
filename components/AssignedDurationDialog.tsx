'use client'
import { useEffect, useId, useRef, useState } from 'react'
import type { Task } from '@/types'
import { durationBasis, type DurationReview } from '@/lib/assignedDuration'
import { postTeam } from '@/lib/client/teamRequest'
import { durationSettings, type ProjectSettings } from '@/lib/projectSettings'
import { durationValue } from '@/lib/workCalendar'
import { durationEntry, enteredHours } from '@/lib/durationEntry'
import DurationInput from './DurationInput'
import { progressDate } from '@/lib/projectProgress'
import './assigned-duration.css'

interface Props {
  task: Task
  projectName: string
  statusDate: string | null
  hourly: boolean
  settings?: ProjectSettings | null
  onClose: () => void
  onSaved: () => void
}

export default function AssignedDurationDialog({task,projectName,statusDate,hourly,settings,onClose,onSaved}:Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const heading = useId()
  const config = durationSettings(settings,true)
  const original = durationValue(task,config)
  const unit = '小时'
  const [entry,setEntry] = useState(() => durationEntry(original,config))
  const value = String(enteredHours(entry,config) ?? '')
  const [reason,setReason] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [review,setReview] = useState<DurationReview|null>(null)
  const basis = durationBasis(task,settings,hourly,statusDate)
  const initial = useRef(basis)
  const stale = basis !== initial.current
  function when(s:string|null) {
    if (!s) return '未设置'
    const time = s.slice(11,16)
    return s.slice(0, hourly || (time && time!=='00:00') ? 16 : 10).replace('T',' ')
  }
  const cutoff = progressDate(statusDate,hourly)
  useEffect(()=>{
    const el = ref.current!
    el.showModal()
    field.current?.focus()
    field.current?.select()
    return () => el.close()
  },[])
  async function submit() {
    if (stale || busy || !value || Number(value)<=0 || Number(value)===Number(original)) return
    setBusy(true);setError('')
    try {
      const path = '/api/projects/'+task.project_id+'/assigned-duration'
      const input = {taskId:task.id,value,basis}
      if (review) {
        const result=await postTeam<{saved:true}>(path,{...input,reason,confirmation:review.confirmation})
        if (!result.saved) throw new Error('未收到保存结果，请刷新任务核对。')
        onSaved()
      } else {
        const result = await postTeam<DurationReview>(path,input)
        setReview(result)
      }
    } catch (e) {
      setError((e as Error).message)
      setReview(null)
    } finally { setBusy(false) }
  }
  return <dialog ref={ref} role="dialog" aria-labelledby={heading} className="assigned-duration"
    onCancel={e=>{e.preventDefault();if(!busy)onClose()}}>
    <form onSubmit={e=>{e.preventDefault();void submit()}}>
      <header><h2 id={heading}>校正计划工期</h2>
        <button aria-label="关闭工期校正" type="button" disabled={busy} onClick={onClose}>×</button>
      </header>
      <section>
        <div className="duration-project">{projectName}</div>
        <h3>{task.name}</h3>
        <div className="duration-cutoff">{hourly?'状态时间':'状态日期'} {when(cutoff)}</div>
        <div className="duration-pair">
          <div>当前计划工期<strong>{original || '—'} {unit}</strong></div>
          <div><label htmlFor={heading+'-duration'}>实际工期</label>
            <DurationInput inputRef={field} id={heading+'-duration'} label="实际工期" config={config} entry={entry}
              disabled={busy} onChange={next=>{setEntry(next);setReview(null);setError('')}}/>
          </div>
        </div>
        <small>按项目工作日历计算。只调整本任务和上级汇总，后续任务的起止日期和工期、状态日期及固定基线保持不变。</small>
        {review && !stale && <div className="duration-preview" role="status">
          <div><strong>调整后</strong><strong>{review.value} {unit}</strong></div>
          <div><span>开始</span><span>{when(task.start_date)}{when(task.start_date)!==when(review.start) && ' → '+when(review.start)}</span></div>
          <div><span>结束</span><span>{when(task.end_date)}{when(task.end_date)!==when(review.end) && ' → '+when(review.end)}</span></div>
          <div><span>完成比例</span><span>{review.percent}%{review.waiting?' · 等待前置任务':''}</span></div>
          {review.pastDeadline && <p>调整后的结束时间晚于截止日期。</p>}
          {!!review.successorConflicts && <p>有 {review.successorConflicts} 条后续依赖与新日期冲突。保存会保留后续任务的原排期，请与项目编辑者核对。</p>}
        </div>}
        <label>修改说明（可选）<input type="text" maxLength={500} disabled={busy} value={reason}
          placeholder="例如，现场验收多用了两小时" onChange={e=>setReason(e.target.value)}/></label>
        {(error||stale)&&<p role="alert">{stale?'任务已变化，请关闭后重新打开。':error}</p>}
      </section>
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" disabled={busy||stale||!value||Number(value)<=0||Number(value)===Number(original)}>
          {busy?'处理中…':review?'确认并保存工期':'预览调整'}</button>
      </footer>
    </form>
  </dialog>
}
