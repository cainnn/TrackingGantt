'use client'
import WorkspaceIcon from '../WorkspaceIcon'
import { useMemo, useState } from 'react'
import type { ProgressMode, Task } from '@/types'
import { acceptsStage, assignedNames, boardStage, finishedStage, workspaceProgress, TASK_PRIORITIES, type TaskPriority, type BoardStage, type WorkspaceData } from '@/lib/projectWorkspace'
import { LIST_STAGES } from '@/lib/projectTaskList'
import type { WorkspacePatch } from '@/lib/client/useWorkspace'
import type { TaskTarget } from '@/lib/client/useCreateProjectTask'
import { useAppSelector } from '@/store/hooks'
import CreateViewTask from './CreateViewTask'
export default function Board({ settings, create, tasks, workspace, statusDate,progressMode, disabled, onTask, onSave, onAllocate, members, names }: {
  settings?: import('@/lib/projectSettings').ProjectSettings | null
  create:(name:string,target:TaskTarget)=>void; tasks: Task[]; workspace: WorkspaceData; statusDate: string | null; progressMode:ProgressMode; disabled: boolean; onTask: (id: string) => void
  onSave: (patch: WorkspacePatch) => Promise<boolean>; onAllocate: (task: Task, button: HTMLElement) => void
  members: { id: string; username: string }[]; names: string[]
}) {
  const [group, setGroup] = useState('stage'), [limit, setLimit] = useState(50)
  const [dragged, setDragged] = useState<Task | null>(null)
  const dated = group === 'stage' && progressMode === 'auto' && !!statusDate
  const [adding,setAdding] = useState<string|null>(null)
  const baseline = useAppSelector(s=>s.draft.baseline)
  const previewMode = group === 'stage' && !disabled && !!baseline && (baseline.progressMode ?? 'auto') !== progressMode
  const saved = useMemo(()=>new Set(baseline?.tasks.map(t=>t.id)),[baseline])
  const groups = group === 'stage' ? Object.entries(LIST_STAGES) : group === 'priority' ? Object.entries(TASK_PRIORITIES) : ['', ...names].map(n => [n, n || '未分配'])
  const people = (t: Task) => assignedNames(t, workspace.taskMeta[t.id])
  const blocked = (t: Task) => previewMode || (group === 'stage' && !!workspace.taskMeta[t.id]?.waitingFor?.length)
  const move = (task: Task, source: string, destination: string) => {
    if (disabled || blocked(task) || !saved.has(task.id) || source === destination) return
    if (group === 'stage') {
      if (!acceptsStage(task, destination as BoardStage, statusDate, progressMode)) return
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
  return <section className="view-panel task-board" aria-label="任务看板"><div className="view-heading"><h2>任务看板</h2>
    <select aria-label="看板分组" value={group} onChange={e => { setGroup(e.target.value); setAdding(null); setLimit(50) }}>
      <option value="stage">按流程状态</option><option value="priority">按优先级</option><option value="assignee">按分配人员</option>
    </select>{previewMode ? <small role="status">正在预览进度模式。点击顶部「保存」后即可修改流程状态。</small> : dated && !disabled && <small>完成状态由状态日期决定。延期请在「状态日期版本」中填写剩余工期。</small>}</div><div className="board-columns">{groups.map(([key, label]) => {
      const rows = tasks.filter(t => group === 'stage' ? boardStage(t, workspace.taskMeta, statusDate,progressMode,settings) === key
        : group === 'priority' ? (workspace.taskMeta[t.id]?.priority ?? t.initialPriority ?? 'normal') === key
        : key ? people(t).includes(key) : !people(t).length)
      const available = !disabled && (group !== 'assignee' || !key || members.some(m => m.username === key))
      const canDrop = available && (!dated || !dragged || acceptsStage(dragged, key as BoardStage, statusDate, progressMode))
      const canAdd = available && (!dated || !finishedStage(key as BoardStage))
      return <section key={key} className="board-column" data-stage={group === 'stage' ? key : undefined}
        data-priority={group === 'priority' ? key : undefined} data-droppable={dragged && canDrop || undefined} onDragOver={e => { if (canDrop) e.preventDefault() }}
        onDrop={e => {
          if (!canDrop) return
          e.preventDefault()
          const task = tasks.find(t => t.id === e.dataTransfer.getData('text/task-id'))
          if (task) move(task, e.dataTransfer.getData('text/source-group'), key)
        }}>
        <h3>
          <i aria-hidden="true" /><b title={label}>{label}</b><span>{rows.length}</span>
          {canAdd && <button aria-label={'在'+label+'中添加任务'} onClick={()=>setAdding(key)}><WorkspaceIcon name="plus" /></button>}
        </h3>
        {adding===key&&<CreateViewTask label={label+' · 任务名称'} disabled={disabled} onCancel={()=>setAdding(null)}
          onCreate={name=>create(name,group==='stage'?{stage:key as BoardStage}:group==='priority'?{priority:key as TaskPriority}:{assignee:key})}/>}
        {rows.slice(0,limit).map(t => {
          const progress = workspaceProgress(t, workspace.taskMeta, statusDate, progressMode, settings)
          const assigned = people(t)
          const color = workspace.taskMeta[t.id]?.color
          return <article key={t.id} className="board-task" style={color ? { borderInlineStart:'4px solid ' + color } : undefined}
            draggable={!disabled && saved.has(t.id) && !blocked(t)}
            onDragEnd={() => setDragged(null)} onDragStart={e => {
              setDragged(t)
              e.dataTransfer.setData('text/task-id', t.id)
              e.dataTransfer.setData('text/source-group', key)
            }}>
            <button className="board-task-title" onClick={() => onTask(t.id)}>{t.name}</button>
            <small className="board-task-period"><WorkspaceIcon name="calendar" size={14} />
              {t.start_date?.slice(0,10) || '待排期'} → {t.end_date?.slice(0,10) || '待排期'}
            </small>
            {workspace.taskMeta[t.id]?.waitingFor && <small className="board-waiting">等待前置「{workspace.taskMeta[t.id].waitingFor!.join('、')}」</small>}
            <div className="board-progress-row">
              <div className="board-task-progress"><i style={{width:progress+'%'}} /></div>
              <span>{progress}%</span>
            </div>
            <div className="board-task-footer">
              <button disabled={disabled||!saved.has(t.id)} title={'分配人员 · '+t.name} onClick={e => onAllocate(t,e.currentTarget)}>
                <WorkspaceIcon name="user" size={15} /><span>{assigned.join('、') || '未分配'}</span>
              </button>
              <select aria-label={t.name+'看板分组'} disabled={disabled||!saved.has(t.id)||blocked(t)} value={key} onChange={e => move(t,key,e.target.value)}>
                {groups.map(([k,l]) => <option value={k} key={k} disabled={dated ? !acceptsStage(t,k as BoardStage,statusDate,progressMode) : group==='assignee'&&!!k&&!members.some(m=>m.username===k)}>{l}</option>)}
              </select>
            </div>
          </article>
        })}
        {!rows.length && adding !== key && <p className="board-empty">暂无任务</p>}
        {rows.length > limit && <button onClick={() => setLimit(n=>n+50)}>再显示 50 项</button>}
      </section>
    })}</div></section>
}
