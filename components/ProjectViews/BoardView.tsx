'use client'
import WorkspaceIcon from '../WorkspaceIcon'
import { useMemo, useState, type ReactNode } from 'react'
import type { ProgressMode, Task } from '@/types'
import { acceptsStage, assignedNames, boardStage, finishedStage, workspaceProgress, TASK_PRIORITIES, type TaskPriority, type BoardStage, type WorkspaceData } from '@/lib/projectWorkspace'
import { LIST_STAGES } from '@/lib/projectTaskList'
import type { WorkspacePatch } from '@/lib/client/useWorkspace'
import type { TaskTarget } from '@/lib/client/useCreateProjectTask'
import { useAppSelector } from '@/store/hooks'
import CreateViewTask from './CreateViewTask'
import { boardColumns, boardPaths, BOARD_SORT, moveBoardColumn, sortBoard, type BoardGroup, type BoardSort } from '@/lib/projectBoard'
import ToolbarActionMenu from '../GanttChart/ToolbarActionMenu'
import ListAddRow from './ListAddRow'
import BoardCard from './BoardCard'

export type BoardOverdue = { active: boolean; ids?: ReadonlySet<string>; reference:string; toggle:()=>void }
export default function Board({ filter, overdue, onLocate, settings, create, tasks, workspace, statusDate,progressMode, disabled, onTask, onSave, onAllocate, members, names }: {
  filter:ReactNode; overdue?:BoardOverdue; onLocate:(id:string)=>void
  settings?: import('@/lib/projectSettings').ProjectSettings | null
  create:(name:string,target:TaskTarget)=>void; tasks: Task[]; workspace: WorkspaceData; statusDate: string | null; progressMode:ProgressMode; disabled: boolean; onTask: (id: string) => void
  onSave: (patch: WorkspacePatch) => Promise<boolean>; onAllocate: (task: Task, button: HTMLElement) => void
  members: { id: string; username: string }[]; names: string[]
}) {
  const [group, setGroup] = useState<BoardGroup>('stage'), [limit, setLimit] = useState(50)
  const [order, setOrder] = useState<string[]>([])
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [moving, setMoving] = useState<string | null>(null)
  const [sort, setSort] = useState<BoardSort>('order')
  const [reverse,setReverse] = useState(false)
  const tree = useAppSelector(s=>s.tasks.viewSnapshot?.tasks ?? s.tasks.tasks)
  const paths = useMemo(()=>boardPaths(tree),[tree])
  const configure = (next:BoardGroup) => {
    setGroup(next); setAdding(null); setLimit(50); setMoving(null); setDragged(null)
    setOrder([]); setCollapsed([])
  }
  const [dragged, setDragged] = useState<(Task & {source:string}) | null>(null)
  const dated = group === 'stage' && progressMode === 'auto' && !!statusDate
  const [adding,setAdding] = useState<string|null>(null)
  const baseline = useAppSelector(s=>s.draft.baseline)
  const previewMode = group === 'stage' && !disabled && !!baseline && (baseline.progressMode ?? 'auto') !== progressMode
  const saved = useMemo(()=>new Set(baseline?.tasks.map(t=>t.id)),[baseline])
  const groups = boardColumns(group === 'stage' ? Object.entries(LIST_STAGES) : group === 'priority' ? Object.entries(TASK_PRIORITIES) : ['', ...names].map(n => [n, n || '未分配']), order)
  const byColumn = useMemo(()=>{
    const cards = sortBoard(tasks.map(task => {
      const meta = workspace.taskMeta[task.id]
      return {task, assigned:assignedNames(task,meta), priority:meta?.priority ?? task.initialPriority ?? 'normal',
        stage:boardStage(task,workspace.taskMeta,statusDate,progressMode,settings),
        progress:workspaceProgress(task,workspace.taskMeta,statusDate,progressMode,settings)}
    }),sort,reverse)
    const map = new Map<string,typeof cards>()
    for (const card of cards) {
      const keys = group==='assignee' ? (card.assigned.length ? card.assigned : ['']) : [card[group]]
      for (const key of keys) {
        const list = map.get(key)
        if (list) list.push(card)
        else map.set(key,[card])
      }
    }
    return map
  },[tasks,workspace.taskMeta,statusDate,progressMode,settings,group,sort,reverse])
  const memberNames=useMemo(()=>new Set(members.map(m=>m.username)),[members])
  const canAssign = (key:string) => !key || memberNames.has(key)
  const canMove = (t:Task,source:string,to:string) => {
    if (disabled || !saved.has(t.id) || blocked(t)) return false
    if (group==='stage') return acceptsStage(t,to as BoardStage,statusDate,progressMode)
    if (group==='priority') return true
    if (!canAssign(source) || !canAssign(to)) return false
    // Virtual allocations have their own hours and cost rules. Never convert
    // one into a person just by dragging a similarly named card.
    const entry=workspace.taskMeta[t.id]
    if (source && entry?.virtualNames?.includes(source)) return false
    if (!to && assignedNames(t,entry).length>1) return false
    return !to || !assignedNames(t,entry).includes(to)
  }
  const blocked = (t: Task) => previewMode || (group === 'stage' && !!workspace.taskMeta[t.id]?.waitingFor?.length)
  const move = (task: Task, source: string, destination: string) => {
    if (source===destination || !canMove(task,source,destination)) return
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
  const target = (key:string) => group==='stage' ? {stage:key as BoardStage}
    : group==='priority'?{priority:key as TaskPriority}:{assignee:key}
  const late = overdue?.ids
  const count = tasks.filter(t=>late?.has(t.id)).length

  return <section className="view-panel task-board" aria-label="任务看板">
    <div className="view-filterbar board-tools">
      {overdue && <button type="button" className="board-overdue" aria-label="逾期任务" aria-pressed={overdue.active}
        title={late ? '高亮逾期任务 · '+overdue.reference : '逾期任务 · Advanced'} disabled={!late} onClick={overdue.toggle}>
        <WorkspaceIcon name="calendar" size={16}/>逾期 {late && count}
      </button>}
      <label>分组依据<select aria-label="看板分组" value={group} onChange={e=>configure(e.target.value as BoardGroup)}>
        <option value="stage">状态</option><option value="priority">优先级</option><option value="assignee">已分配</option>
      </select></label>
      <label>排序依据<select aria-label="看板排序" value={sort} onChange={e=>setSort(e.target.value as BoardSort)}>
        {Object.entries(BOARD_SORT).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      <button type="button" aria-label="反向排序" aria-pressed={reverse} title={reverse?'切换为升序':'切换为降序'}
        onClick={()=>setReverse(v=>!v)}>{reverse?'↓':'↑'}</button>
      {!!(collapsed.length || order.length) && <button type="button" onClick={()=>{setOrder([]);setCollapsed([])}}>还原列</button>}
      <span>{tasks.length} 项任务</span>
      {filter}
    </div>
    {previewMode ? <p className="board-tip" role="status">正在预览进度模式。点击顶部「保存」后即可修改流程状态。</p>
      : dated && !disabled && <p className="board-tip">完成状态由状态日期决定。延期请在「状态日期版本」中填写剩余工期。</p>}
    <div className="board-columns">
      {groups.map(([key, label], index) => {
        const rows = byColumn.get(key) ?? []
        const folded = collapsed.includes(key)
        const available = !disabled && (group !== 'assignee' || canAssign(key))
        const canAdd = available && !previewMode && (!dated || !finishedStage(key as BoardStage))
        const reorder = (from:string,to:string)=>setOrder(moveBoardColumn(groups,from,to))
        const fold = () => {
          setCollapsed(current=>folded?current.filter(v=>v!==key):[...current,key])
          if (adding===key) setAdding(null)
        }
        return <section key={group+':'+key} className="board-column" data-board-column={key}
          data-folded={folded || undefined} data-stage={group === 'stage' ? key : undefined}
          data-priority={group === 'priority' ? key : undefined}
          data-droppable={(moving!==null ? moving!==key : dragged && canMove(dragged,dragged.source,key)) || undefined}
          onDragOver={e => { if (moving!==null || (dragged && canMove(dragged,dragged.source,key))) e.preventDefault() }}
          onDrop={e => {
            e.preventDefault()
            if (moving!==null) {reorder(moving,key);setMoving(null);return}
            if (dragged && e.dataTransfer.getData('text/task-id')===dragged.id) {
              const task=tasks.find(t=>t.id===dragged.id)
              if (task) move(task,dragged.source,key)
            }
            setDragged(null)
          }}>
          {folded ? <button type="button" className="board-restore" aria-label={'展开'+label+'列'} onClick={fold}>
            <WorkspaceIcon name="expand" size={16}/><span>{rows.length}</span><b>{label}</b>
          </button> : <>
            <h3 draggable onDragStart={e=>{
              e.dataTransfer.setData('text/board-column',key);e.dataTransfer.effectAllowed='move';setMoving(key)
            }} onDragEnd={()=>setMoving(null)}>
              <i aria-hidden="true"/><b title={label}>{label}</b><span>{rows.length}</span>
              <button type="button" className="board-fold" aria-label={'收起'+label+'列'} title="收起此列" onClick={fold}>
                <WorkspaceIcon name="collapse" size={15}/>
              </button>
              {canAdd && <button type="button" aria-label={'在'+label+'中添加任务'} onClick={()=>setAdding(key)}><WorkspaceIcon name="plus" /></button>}
              <ToolbarActionMenu label={label+'列操作'} align="right" iconOnly icon={<WorkspaceIcon name="more" size={17}/>}
                actions={[
                  {label:'向左移动',disabled:index===0,onSelect:()=>reorder(key,groups[index-1][0])},
                  {label:'向右移动',disabled:index===groups.length-1,onSelect:()=>reorder(key,groups[index+1][0])},
                  {label:'收起此列',divider:true,onSelect:fold},
                ]}/>
            </h3>
            {adding===key && canAdd && <CreateViewTask label={label+' · 任务名称'} disabled={disabled}
              onCancel={()=>setAdding(null)} onCreate={name=>create(name,target(key))}/>}
            {rows.slice(0,limit).map(card=>{
              const t=card.task, meta=workspace.taskMeta[t.id]
              const locked=disabled || !saved.has(t.id) || blocked(t) ||
                (group==='assignee' && (!canAssign(key) || !!meta?.virtualNames?.includes(key)))
              return <BoardCard key={t.id} {...card} path={paths.get(t.id)} color={meta?.color} waiting={meta?.waitingFor}
                highlight={!!overdue?.active && !!late?.has(t.id)} group={group} source={key} destinations={groups}
                disabled={disabled} saved={saved.has(t.id)} locked={locked} canMove={to=>canMove(t,key,to)}
                onTask={()=>onTask(t.id)} onLocate={()=>onLocate(t.id)} onAllocate={el=>onAllocate(t,el)}
                onMove={to=>move(t,key,to)} onDrag={value=>setDragged(value?{...value,source:key}:null)}
                onPriority={priority=>void onSave({action:'task',taskId:t.id,patch:{priority}})}/>
            })}
            {rows.length>limit && <button type="button" className="board-more" onClick={()=>setLimit(n=>n+50)}>再显示 50 项</button>}
            {canAdd ? <ListAddRow label={label} kind="both" add={(name,milestone)=>create(name,{...target(key),milestone})}/>
              : !rows.length && <p className="board-empty">暂无任务</p>}
          </>}
        </section>
      })}
    </div>
  </section>
}
