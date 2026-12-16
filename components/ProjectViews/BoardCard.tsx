'use client'

import { useRef, useState } from 'react'
import type { Task } from '@/types'
import { TASK_PRIORITIES, type BoardStage, type TaskPriority } from '@/lib/projectWorkspace'
import { LIST_STAGES } from '@/lib/projectTaskList'
import type { BoardGroup } from '@/lib/projectBoard'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import { useAppDispatch } from '@/store/hooks'
import { deleteTasks, markDirty, setEditDescription, updateTasks } from '@/store/slices/tasksSlice'
import { labelDraftStep } from '@/store/draftHistory'
import TaskOwnerLabel from '../TaskOwnerLabel'
import WorkspaceIcon from '../WorkspaceIcon'
import ToolbarActionMenu from '../GanttChart/ToolbarActionMenu'

export default function BoardCard({task, path, assigned, progress, priority, stage, color, waiting, highlight,
  group, source, destinations, disabled, saved, locked, canMove, onTask, onAllocate, onLocate, onMove,
  onPriority, onDrag}: {
  task: Task; path?: string; assigned: string[]; progress: number
  priority: TaskPriority; stage: BoardStage; color?: string | null; waiting?: string[]; highlight: boolean
  group: BoardGroup; source: string; destinations: string[][]
  disabled: boolean; saved: boolean; locked: boolean
  canMove: (to:string) => boolean
  onTask: () => void; onLocate: () => void; onAllocate: (target: HTMLElement) => void
  onMove: (key:string) => void; onDrag: (task: Task | null) => void
  onPriority: (value:TaskPriority) => void
}) {
  const dispatch = useAppDispatch()
  const options = useScheduleOptions()
  const [name, setName] = useState<string | null>(null)
  const select = useRef<HTMLSelectElement>(null)
  const title = useRef<HTMLButtonElement>(null)
  const rename = (save: boolean) => {
    const next = name?.trim()
    if (save && next && next !== task.name && !disabled) {
      dispatch(labelDraftStep({label:'重命名任务', directTaskIds:[task.id]}))
      dispatch(updateTasks([{...task, name:next}]))
      dispatch(markDirty([task.id]))
      dispatch(setEditDescription({taskId:task.id, description:'重命名「'+task.name+'」→「'+next+'」'}))
    }
    setName(null)
    requestAnimationFrame(() => title.current?.focus({preventScroll:true}))
  }
  const remove = () => {
    if (disabled || !confirm('确定从计划中删除「'+task.name+'」及关联依赖？保存前可以撤销。')) return
    dispatch(labelDraftStep({label:'删除任务',directTaskIds:[task.id]}))
    dispatch(deleteTasks([task.id],options))
  }
  const move = () => {
    select.current?.focus()
    try { select.current?.showPicker?.() } catch { /* The focused select remains accessible via keyboard. */ }
  }
  const draggable = !locked && name === null
  return <article data-board-task={task.id} className="board-task" data-overdue={highlight || undefined}
    style={color ? {borderInlineStartColor:color} : undefined} draggable={draggable}
    onDragEnd={() => onDrag(null)} onDragStart={e => {
      if (!draggable) { e.preventDefault(); return }
      onDrag(task)
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/task-id', task.id)
      e.dataTransfer.setData('text/source-group', source)
    }}>
    <div className="board-card-path">
      <span title={path || '项目根目录'}>{path || '项目根目录'}</span>
      <ToolbarActionMenu label={task.name+'的卡片操作'} align="right" iconOnly icon={<WorkspaceIcon name="more"/>}
        actions={[
          {label:'任务设置',icon:<WorkspaceIcon name="settings" size={16}/>,onSelect:onTask},
          {label:'在甘特图中定位',icon:<WorkspaceIcon name="gantt" size={16}/>,onSelect:onLocate},
          ...(!disabled ? [
            {label:'重命名',icon:<WorkspaceIcon name="edit" size={16}/>,onSelect:()=>setName(task.name)},
            {label:'移至其他列',icon:<WorkspaceIcon name="right" size={16}/>,onSelect:move, disabled:locked},
            {label:'删除任务',icon:<WorkspaceIcon name="trash" size={16}/>,onSelect:remove, danger:true, divider:true},
          ] : []),
        ]}/>
    </div>
    {name === null || disabled ?
      <button type="button" ref={title} className="board-task-title" onClick={onTask}>
        <i className={task.is_milestone?'list-milestone-icon':'list-task-icon'} aria-hidden="true"/>{task.name}
      </button> :
      <form className="board-rename" onSubmit={e=>{e.preventDefault(); rename(true)}}
        onKeyDown={e=>{e.stopPropagation(); if (!e.nativeEvent.isComposing && e.key==='Escape') {e.preventDefault();rename(false)}}}>
        <input autoFocus onFocus={e=>e.target.select()} value={name} maxLength={255} required aria-label="重命名任务" onChange={e=>setName(e.target.value)}/>
        <button type="submit" disabled={!name.trim()} aria-label="确认名称"><WorkspaceIcon name="check"/></button>
        <button type="button" onClick={()=>rename(false)} aria-label="取消重命名"><WorkspaceIcon name="close"/></button>
      </form>}
    <button type="button" className="board-task-period" title="查看任务日期" onClick={onTask}>
      <WorkspaceIcon name="calendar" size={14}/>
      {task.start_date?.slice(0,10) || '待排期'}{!task.is_milestone && ' → ' + (task.end_date?.slice(0,10) || '待排期')}
      {highlight && <b>逾期</b>}
    </button>
    {!!waiting?.length && <small className="board-waiting">等待前置「{waiting.join('、')}」</small>}
    <div className="board-progress-row">
      <div className="board-task-progress"><i style={{width:progress+'%'}}/></div><span>{progress}%</span>
    </div>
    <div className="board-task-footer">
      <button type="button" disabled={disabled || !saved} title={'分配人员 · '+task.name} onClick={e=>onAllocate(e.currentTarget)}>
        <TaskOwnerLabel names={assigned.join('、')}/>
      </button>
      {group !== 'priority' && <select aria-label={task.name+'的优先级'} data-priority={priority} disabled={disabled || !saved}
        value={priority} onChange={e=>onPriority(e.target.value as TaskPriority)}>
        {Object.entries(TASK_PRIORITIES).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select>}
      {group !== 'stage' && <span className="board-card-stage" data-stage={stage}>{LIST_STAGES[stage]}</span>}
      <select ref={select} aria-label={task.name+'看板分组'} disabled={locked} value={source}
        onChange={e=>onMove(e.target.value)}>
        {destinations.map(([k,l])=><option value={k} key={k} disabled={k!==source && !canMove(k)}>{l}</option>)}
      </select>
    </div>
  </article>
}
