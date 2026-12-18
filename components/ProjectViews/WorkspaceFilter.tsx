'use client'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { Task } from '@/types'
import { assignedNames, BOARD_STAGES, TASK_PRIORITIES } from '@/lib/projectWorkspace'
import { emptyFilters, workspaceFilterCount, type WorkspaceFilters } from '@/lib/workspaceFilters'
import type { TaskDateFilter } from '@/lib/taskDateFilter'
import TaskDateFilterControls from '@/components/GanttChart/TaskDateFilterControls'
import FilterPresets, { type FilterLibrary } from './FilterPresets'
export default function WorkspaceFilter({library,canFilterMine,tasks,meta,overdueCount,value,onChange,query,onQuery,dateFilter,onDateFilter,today}: { library?:FilterLibrary;canFilterMine?:boolean;tasks:Task[];overdueCount?:number;meta:Record<string,import('@/lib/projectWorkspace').TaskMeta>;value:WorkspaceFilters;onChange:(v:WorkspaceFilters)=>void;query:string;onQuery:(s:string)=>void;dateFilter:TaskDateFilter|null;onDateFilter:(d:TaskDateFilter|null)=>void;today:string }) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<CSSProperties>({})
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!open || !trigger.current) return
    const button = trigger.current
    const workspace = button.closest('main')
    const viewport = window.visualViewport
    function place() {
      const anchor = button.getBoundingClientRect()
      const bounds = workspace?.getBoundingClientRect()
      const x = viewport?.offsetLeft ?? 0
      const y = viewport?.offsetTop ?? 0
      const right = x + (viewport?.width ?? document.documentElement.clientWidth)
      const bottom = y + (viewport?.height ?? window.innerHeight)
      const minX = Math.max(x, bounds?.left ?? x) + 8
      const maxX = Math.min(right, bounds?.right ?? right) - 8
      const width = Math.min(330, Math.max(0, maxX - minX))
      const left = Math.max(minX, Math.min(anchor.right - width, maxX - width))
      const below = bottom - anchor.bottom - 16
      const above = anchor.top - y - 16
      if (below < 320 && above > below) {
        setPosition({ left, width, bottom: Math.max(8, window.innerHeight - anchor.top + 8), maxHeight: Math.min(above, bottom-y-16) })
      } else {
        const top = Math.max(y+8, Math.min(anchor.bottom+8, bottom-120))
        setPosition({ left, width, top, maxHeight: Math.max(0, bottom-top-8) })
      }
    }
    place()
    const observer = new ResizeObserver(place)
    if (workspace) observer.observe(workspace)
    observer.observe(button)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    function outside(event: PointerEvent) {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.isComposing) close()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const count = workspaceFilterCount(value) + Number(!!query) + Number(!!dateFilter)
  return <div className="workspace-filter"><button ref={trigger} aria-haspopup="dialog" type="button" aria-expanded={open} aria-controls="workspace-filter-panel" className={count?'filter-active':''} onClick={()=>setOpen(v=>!v)} title="筛选器" aria-label={count ? '筛选器，已启用' + count + '项' : '筛选器'}>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M1 4h14M4 8h8m-6 4h4"/></svg>
    <span>筛选器</span>{count>0&&<b>{count}</b>}
  </button>
  {open&&createPortal(<div ref={panel} style={position} className="workspace-filter-panel" id="workspace-filter-panel" role="dialog" aria-label="项目筛选器"><div className="view-heading"><h3>筛选器</h3><button aria-label="关闭筛选器" onClick={close}>×</button></div>
    {library && <FilterPresets library={library} hasConditions={count>0} canFilterOverdue={overdueCount!=null}
      current={{query,filters:value,dateFilter}}
      onApply={item=>{ onQuery(item.query); onChange(item.filters); onDateFilter(item.dateFilter) }}/>}
    <label>任务搜索<input aria-label="筛选任务名称" value={query} onChange={e=>onQuery(e.target.value)} placeholder="名称、人员、#编号，可用空格组合" maxLength={200} /></label>
    <div className="task-filter-fields">
      <label>类型<select value={value.type} onChange={e=>onChange({...value,type:e.target.value as WorkspaceFilters['type']})}><option value="all">所有</option><option value="task">普通任务</option><option value="milestone">里程碑</option></select></label>
      <label>优先级<select aria-label="筛选优先级" value={value.priority ?? ''}
        onChange={e=>onChange({...value,priority:e.target.value as WorkspaceFilters['priority']})}>
        <option value="">全部</option>{Object.entries(TASK_PRIORITIES).map(([k,label])=><option key={k} value={k}>{label}</option>)}
      </select></label>
      <label>流程状态<select value={value.stage} onChange={e=>onChange({...value,stage:e.target.value})}><option value="">全部</option>{Object.entries(BOARD_STAGES).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
      <label>按完成比例<select value={value.progress} onChange={e=>onChange({...value,progress:e.target.value as WorkspaceFilters['progress']})}><option value="all">全部</option><option value="notstarted">未开始</option><option value="started">进行中</option><option value="completed">已完成</option></select></label>
      <label>分配给<select value={value.assignee} onChange={e=>onChange({...value,onlyMine:false,assignee:e.target.value})}><option value="">全部</option><option>未分配</option>{[...new Set(tasks.flatMap(t=>assignedNames(t, meta[t.id])))].map(n=><option key={n}>{n}</option>)}</select></label>
    </div>
    {(canFilterMine||value.onlyMine)&&<label className="mine-only-filter">
      <input type="checkbox" checked={!!value.onlyMine} onChange={e=>onChange({...value,assignee:'',onlyMine:e.target.checked})}/>
      只看分配给我的任务</label>}
    <label className="overdue-only-filter" title={overdueCount==null?'逾期任务需要 Advanced 或更高版本':'只显示计划完成时间已过、仍未完成的任务'}>
      <input type="checkbox" disabled={overdueCount==null} checked={!!value.overdueOnly}
        onChange={e=>onChange({...value,overdueOnly:e.target.checked})}/>只看逾期任务{overdueCount==null?' · Advanced':` (${overdueCount})`}</label>
    <label className="critical-only-filter"><input type="checkbox" checked={!!value.criticalOnly}
      onChange={e => onChange({ ...value, criticalOnly: e.target.checked })} />只看关键任务</label>
    <div className="filter-date"><span>日期范围</span><TaskDateFilterControls inline value={dateFilter} today={today} onChange={onDateFilter} /></div>
    <div className="view-controls"><button onClick={()=>{onChange(emptyFilters());onQuery('');onDateFilter(null)}}>清除筛选器</button><button onClick={close}>完成</button></div>
    <p>所有条件同时生效。关键路径按完整项目计算，甘特图保留上级任务。</p>
  </div>, document.body)}</div>
}
