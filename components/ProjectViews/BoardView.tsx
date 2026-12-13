'use client'
import { useMemo, useState } from 'react'
import type { ProgressMode, Task } from '@/types'
import { assignedNames, boardStage, TASK_PRIORITIES, type TaskPriority, type BoardStage, type WorkspaceData } from '@/lib/projectWorkspace'
import { LIST_STAGES } from '@/lib/projectTaskList'
import { computeTaskProgress } from '@/lib/projectProgress'
import type { WorkspacePatch } from '@/lib/client/useWorkspace'
import type { TaskTarget } from '@/lib/client/useCreateProjectTask'
import { useAppSelector } from '@/store/hooks'
import CreateViewTask from './CreateViewTask'
export default function Board({ create, tasks, workspace, statusDate,progressMode, disabled, onTask, onSave, onAllocate, members, names }: {
  create:(name:string,target:TaskTarget)=>void; tasks: Task[]; workspace: WorkspaceData; statusDate: string | null; progressMode:ProgressMode; disabled: boolean; onTask: (id: string) => void
  onSave: (patch: WorkspacePatch) => Promise<boolean>; onAllocate: (task: Task, button: HTMLElement) => void
  members: { id: string; username: string }[]; names: string[]
}) {
  const [group, setGroup] = useState('stage'), [limit, setLimit] = useState(50)
  const [adding,setAdding] = useState<string|null>(null)
  const baseline = useAppSelector(s=>s.draft.baseline)
  const saved = useMemo(()=>new Set(baseline?.tasks.map(t=>t.id)),[baseline])
  const groups = group === 'stage' ? Object.entries(LIST_STAGES) : group === 'priority' ? Object.entries(TASK_PRIORITIES) : ['', ...names].map(n => [n, n || '未分配'])
  const people = (t: Task) => assignedNames(t, workspace.taskMeta[t.id])
  const blocked = (t: Task) => group === 'stage' && !!workspace.taskMeta[t.id]?.waitingFor?.length
  const move = (task: Task, source: string, destination: string) => {
    if (disabled || blocked(task) || !saved.has(task.id) || source === destination) return
    if (group === 'stage') {
      void onSave({ action: 'task', taskId: task.id, patch: { stage: destination as BoardStage } })
      return
    }
    if (group === 'priority') {
      void onSave({action:'task',taskId:task.id,patch:{priority:destination as TaskPriority}})
      return
    }
    const member = members.find(m => m.username === destination)
    if (destination && !member) return
    const entry = workspace.taskMeta[task.id]
    const legacy = members.find(m => m.username === task.assignee)
    const current = entry?.people ?? (legacy ? [{ userId: legacy.id, username: legacy.username, hours: entry?.effortHours ?? 0 }] : [])
    const next = current.filter(p => p.username !== source)
    if (member && !next.some(p => p.userId === member.id)) {
      next.push({ userId: member.id, username: member.username, hours: current.find(p => p.username === source)?.hours ?? 0 })
    }
    void onSave({ action: 'people', taskId: task.id, people: next })
  }
  return <section className="view-panel" aria-label="任务看板"><div className="view-heading"><h2>任务看板</h2>
    <select aria-label="看板分组" value={group} onChange={e => { setGroup(e.target.value); setAdding(null); setLimit(50) }}>
      <option value="stage">按流程状态</option><option value="priority">按优先级</option><option value="assignee">按分配人员</option>
    </select></div><div className="board-columns">{groups.map(([key, label]) => {
      const rows = tasks.filter(t => group === 'stage' ? boardStage(t, workspace.taskMeta, statusDate,progressMode) === key
        : group === 'priority' ? (workspace.taskMeta[t.id]?.priority ?? t.initialPriority ?? 'normal') === key
        : key ? people(t).includes(key) : !people(t).length)
      const canDrop = !disabled && (group !== 'assignee' || !key || members.some(m => m.username === key))
      return <section key={key} className="board-column" onDragOver={e => { if (canDrop) e.preventDefault() }}
        onDrop={e => {
          if (!canDrop) return
          e.preventDefault()
          const task = tasks.find(t => t.id === e.dataTransfer.getData('text/task-id'))
          if (task) move(task, e.dataTransfer.getData('text/source-group'), key)
        }}>
        <h3>{label}<span>{rows.length}</span>{canDrop&&<button aria-label={'在'+label+'中添加任务'} onClick={()=>setAdding(key)}>＋</button>}</h3>
        {adding===key&&<CreateViewTask label={label+' · 任务名称'} disabled={disabled} onCancel={()=>setAdding(null)}
          onCreate={name=>create(name,group==='stage'?{stage:key as BoardStage}:group==='priority'?{priority:key as TaskPriority}:{assignee:key})}/>}{rows.slice(0,limit).map(t => <article className="board-task" style={{borderInlineStart:'4px solid '+(workspace.taskMeta[t.id]?.color || '#52bfca')}} draggable={!disabled && saved.has(t.id) && !blocked(t)}
          onDragStart={e => { e.dataTransfer.setData('text/task-id', t.id); e.dataTransfer.setData('text/source-group', key) }} key={t.id}>
          <button className="board-task-title" onClick={() => onTask(t.id)}>{t.name}</button>
          <small>{t.start_date?.slice(0,10) || '待排期'} → {t.end_date?.slice(0,10) || '待排期'}</small>
          {workspace.taskMeta[t.id]?.waitingFor && <small className="board-waiting">等待前置「{workspace.taskMeta[t.id].waitingFor!.join('、')}」</small>}
          <div className="board-task-progress"><i style={{width:(workspace.taskMeta[t.id]?.waitingFor ? 0 : computeTaskProgress(t,statusDate,progressMode))+'%'}} /></div>
          <div className="board-task-footer"><button disabled={disabled||!saved.has(t.id)} title={'分配人员 · '+t.name} onClick={e => onAllocate(t,e.currentTarget)}>分配 · {people(t).join('、') || '未分配'}</button>
            <select aria-label={t.name+'看板分组'} disabled={disabled||!saved.has(t.id)||blocked(t)} value={key} onChange={e => move(t,key,e.target.value)}>
              {groups.map(([k,l]) => <option value={k} key={k} disabled={group==='assignee'&&!!k&&!members.some(m=>m.username===k)}>{l}</option>)}</select>
          </div></article>)}
        {rows.length > limit && <button onClick={() => setLimit(n=>n+50)}>再显示 50 项</button>}
      </section>
    })}</div></section>
}
