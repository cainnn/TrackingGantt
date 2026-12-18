'use client'

import { useBenefit } from '@/lib/client/useBenefit'
import { createContext, useContext, useState } from 'react'
import { estimatedHours, taskEfforts } from '@/lib/effort'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import type { Task, ProgressMode } from '@/types'
import { boardStage, TASK_PRIORITIES, type TaskMeta, type TaskPriority } from '@/lib/projectWorkspace'
import { LIST_STAGES } from '@/lib/projectTaskList'
import type { WorkspacePatch } from '@/lib/client/useWorkspace'
import type { AllocationTarget } from './PeopleAllocationPicker'
import { TaskRecordedTime } from './TaskDetailActivity'

export type TaskPreview = (taskId: string, sheet: HTMLElement) => void | (() => void)
type DetailWorkspace = {
  preview?: import('react').RefObject<TaskPreview | null>
  meta: Record<string,TaskMeta>
  busy: boolean
  error: string
  save?: (patch: WorkspacePatch) => Promise<boolean>
  allocate?: (target: AllocationTarget) => void
  locations?: ReadonlyMap<string, import('@/lib/taskNavigation').TaskLocation>
  locate?: (id: string) => void
}

// The editor is also opened by the chart, toolbar, list, board and calendar.
// Use the page's existing workspace revision and permissions in all entry points.
export const TaskDetailWorkspace = createContext<DetailWorkspace>({meta:{},busy:false,error:''})

type ProgressProps = {
  task: Task
  statusDate: string | null
  mode: ProgressMode
  summary: boolean
  progress: number
  reported: string
  setReported: (value:string) => void
  canUpdate: boolean
}
export function TaskProgressRow({task,statusDate,mode,summary,progress,reported,setReported,canUpdate}:ProgressProps) {
  const timeEnabled=useBenefit('time')
  const {meta,save,busy}=useContext(TaskDetailWorkspace)
  const entry=meta[task.id]
  const { settings } = useScheduleOptions()
  const byCount = settings?.progressWeight === 'count'
  const editable=mode==='manual' && !summary
  const blocked=mode==='auto' && entry?.waitingFor?.length
  const percent=blocked ? 0 : Math.max(0,Math.min(100,progress))
  const stage=summary ? percent===100?'done':percent>0?'in_progress':'open'
    : boardStage(editable?{...task,percent_done:percent}:task,meta,statusDate,mode,settings)
  const priority=entry?.priority ?? task.initialPriority ?? 'normal'
  return <div className="task-progress-row">
    <div className="detail-progress">
      <div className="detail-progress-track">
        {editable ? <input aria-label="调整任务完成比例" type="range" min={0} max={100} step={10} value={percent}
          aria-valuetext={reported+'%'} onChange={e=>setReported(e.target.value)} />
          : <div role="progressbar" aria-label="完成比例" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <i style={{width:percent+'%'}}/></div>}
        {editable ? <label><input aria-label="填报完成比例" type="number" min={0} max={100} step={1}
          value={reported} onChange={e=>setReported(e.target.value)} />%</label> : <strong>{percent}%</strong>}
      </div>
      <small>{summary ? byCount ? '按叶子任务数量平均' : '按子任务工期加权' : editable ? '手动填报完成比例' : blocked ? '等待前置任务完成' : '按状态日期自动计算'}</small>
    </div>
    <span className="detail-stage" data-stage={blocked?'blocked':stage} title={blocked?entry?.waitingFor?.join('、'):undefined}>
      <i/>{blocked?'等待前置':LIST_STAGES[stage]}</span>
    <label className="detail-priority" data-priority={priority} title={canUpdate?'优先级独立保存':'任务优先级'}>
      <span aria-hidden="true">{priority==='low'?'↓':'↑'}</span>
      <select aria-label="任务优先级" disabled={!canUpdate||busy} value={priority}
        onChange={e=>void save?.({action:'task',taskId:task.id,patch:{priority:e.target.value as TaskPriority}})}>
        {Object.entries(TASK_PRIORITIES).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select>
    </label>
    {timeEnabled && canUpdate && <TaskRecordedTime project={task.project_id} task={task.id}/>}
  </div>
}

export function TaskEstimate({task,canUpdate}:{task:Task;canUpdate:boolean}) {
  const taskId = task.id
  const { settings, workspace, members } = useScheduleOptions()
  const {meta,save,busy}=useContext(TaskDetailWorkspace)
  const effort=meta[taskId]?.effortHours
  const [draft,setDraft]=useState<string|null>(null)
  const entry=meta[taskId]
  if (settings && (entry?.people?.length || entry?.labor?.length || settings.workloadMode==='duration' && !entry?.people && task.assignee)) {
    const hours = [...taskEfforts(task,entry,workspace?.resources ?? [],members),...(entry?.labor ?? [])]
      .reduce((sum,p)=>sum+(estimatedHours(task,settings,p)??0),0)
    return <div className="detail-estimate"><label>估算工时</label>
      <span title="通过分配人员与资源调整">{Number(hours.toFixed(2))} 小时</span></div>
  }
  return <div className="detail-estimate">
    <label>估算工时</label>
    {draft===null?<button type="button" aria-label="修改估算工时" disabled={!canUpdate||busy}
      onClick={()=>setDraft(String(effort??''))}>{effort==null?'未设置':effort+' 小时'}</button>
      : <form onSubmit={async e=>{
        e.preventDefault()
        if(await save?.({action:'task',taskId,patch:{effortHours:draft===''?null:Number(draft)}}))setDraft(null)
      }}>
        <input type="number" aria-label="预计小时数" min={0} max={100000} step="any" autoFocus value={draft}
          onChange={e=>setDraft(e.target.value)} />
        <button disabled={!canUpdate||busy} title="单独保存工时" aria-label="保存估算工时">✓</button>
        <button type="button" aria-label="取消修改估算工时" onClick={()=>setDraft(null)}>×</button>
      </form>}
  </div>
}
