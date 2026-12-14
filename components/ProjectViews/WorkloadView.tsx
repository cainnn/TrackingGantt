'use client'
import { useMemo, useState } from 'react'
import {exportWorkspaceTable} from '@/lib/client/exportWorkspaceTable'
import type { VirtualAllocation } from '@/lib/teamWorkspace'
import type { Task } from '@/types'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import { WORKLOAD_MODES, type ProjectSettings } from '@/lib/projectSettings'
import { capacityInSpan } from '@/lib/effort'
import { dayNumber, dayString, workload, combinedWorkload, type TaskMeta, type Resource } from '@/lib/projectWorkspace'
import { getTodayYmd } from '@/lib/statusDatePolicy'
export default function WorkloadView({ tasks, meta, calendars, projectSettings, resources=[], statusDate, onTask, onEstimate, onAllocate, allocations=[], readOnly = false }: {
  projectSettings?: Record<string, ProjectSettings | null | undefined>
  onAllocate?:(task:Task,element:HTMLElement)=>void; allocations?:VirtualAllocation[]; tasks: Task[]; meta: Record<string, TaskMeta>; calendars?:Record<string,Resource[]>; resources?: Resource[]; statusDate: string | null; onTask: (id: string) => void; onEstimate?: (id: string, hours: number | null) => void; readOnly?: boolean
}) {
  const { settings } = useScheduleOptions()
  const [anchor, setAnchor] = useState<string | null>(null), [mode, setMode] = useState('tasks'), [selection, setSelection] = useState<{id:string;virtual:boolean;day:number}|null>(null)
  const [days,setDays]=useState(14),[query,setQuery]=useState(''),[over,setOver]=useState(false)
  const start = dayNumber(anchor ?? statusDate ?? getTodayYmd()) ?? 0
  const rows = useMemo(() => calendars ? combinedWorkload(tasks,meta,calendars,start,days,projectSettings) : workload(tasks, meta, resources, start,days,settings), [tasks, meta, resources, calendars,start,days,projectSettings,settings])
  const [pickTask,setPickTask]=useState('')
  const virtualRows=useMemo(()=>{
    const groups=new Map<string,VirtualAllocation[]>()
    const byTask=new Map(tasks.map(t=>[t.id,t]))
    for(const a of allocations) if(a.kind==='labor'){
      const group=groups.get(a.id)??[]; group.push(a);groups.set(a.id,group)
    }
    return [...groups.entries()].map(([id,group])=>{
      const name=group[0].name, calendars:Record<string,Resource[]>={}
      const assigned:Task[]=[], estimates:Record<string,TaskMeta>={}
      for(const a of group){
        calendars[a.project_id]=[{name,hoursPerDay:a.capacity,workdays:a.workdays}]
        const t=a.task_id?byTask.get(a.task_id):null
        if(t){assigned.push({...t,assignee:name});estimates[t.id]={effortHours:a.quantity}}
      }
      return {...combinedWorkload(assigned,estimates,calendars,start,days,projectSettings ?? Object.fromEntries(group.map(a => [a.project_id,settings])))[0],id,virtual:true}
    })
  },[allocations,tasks,start,days,projectSettings,settings])
  const allRows=[...rows.map(row=>({...row,id:row.name,virtual:false})),...virtualRows].filter(row=>row.name.toLowerCase().includes(query.toLowerCase())&&(!over||row.cells.some(c=>c.hours>c.capacity)))
  const selectedRow=selection&&allRows.find(r=>r.id===selection.id&&r.virtual===selection.virtual)
  const selected=selection&&selectedRow?selectedRow.cells[selection.day-start]?.taskIds??[]:[]
  const selectedName=selectedRow?.name,virtualSelection=selection?.virtual
  return <section className="view-panel workload-view" aria-label="工作负载">
    <div className="view-heading"><div><h2>工作负载</h2><p>{settings ? WORKLOAD_MODES[settings.workloadMode] + ' · ' + (settings.resourceCalendar ? '使用资源日历' : '使用项目工作周') : '工时按人员或虚拟资源的工作日分摊。'}</p></div><select aria-label="负载统计方式" value={mode} onChange={e => setMode(e.target.value)}><option value="tasks">任务数</option><option value="hours">预计工时</option><option value="percent">容量占比</option></select></div>
    <div className="view-controls"><button onClick={() => setAnchor(dayString(start - days))}>上一周期</button><input aria-label="工作负载起始日期" type="date" value={dayString(start)} onChange={e => e.target.value && setAnchor(e.target.value)} /><button onClick={() => setAnchor(dayString(start + days))}>下一周期</button><button onClick={() => setAnchor(null)}>回到参考日期</button>
      <select aria-label="工作负载周期" value={days} onChange={e=>setDays(Number(e.target.value))}>{[7,14,30].map(n=><option key={n} value={n}>{n} 天</option>)}</select>
      <input type="search" aria-label="搜索资源" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索人员或虚拟资源"/>
      <label><input type="checkbox" checked={over} onChange={e=>setOver(e.target.checked)}/> 仅超载</label>
      <button onClick={()=>void exportWorkspaceTable('工作负载',['资源',...Array.from({length:days},(_,i)=>dayString(start+i))],allRows.map(r=>[r.name,...r.cells.map(c=>mode==='tasks'?c.taskIds.length:mode==='hours'?+c.hours.toFixed(2):c.capacity?Math.round(100*c.hours/c.capacity)+'%':c.hours?'超载':'—')]))}>导出 Excel</button></div>
    {onAllocate&&!readOnly&&<div className="resource-tools"><label>分配人员 <select value={pickTask} onChange={e=>setPickTask(e.target.value)}><option value="">选择任务</option>{tasks.map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select></label><button disabled={!pickTask} onClick={e=>{const t=tasks.find(t=>t.id===pickTask);if(t)onAllocate(t,e.currentTarget)}}>设置人员工时</button></div>}
    <div className="load-table-scroll"><table className="workspace-table load-table"><thead><tr><th>人员</th>{Array.from({ length: days }, (_, i) => <th key={i}>{dayString(start + i).slice(5)}<small>{['日','一','二','三','四','五','六'][new Date((start+i)*86400000).getUTCDay()]}</small></th>)}</tr></thead><tbody>{allRows.map(row => <tr key={(row.virtual?'virtual:':'person:')+row.id}><th>{row.name}{row.virtual?' · 虚拟资源':''}</th>{row.cells.map((cell, i) => <td key={i}><button className={`load-cell ${cell.hours > cell.capacity ? 'is-overloaded' : cell.taskIds.length ? 'has-work' : ''}`} disabled={!cell.taskIds.length} onClick={() => {setSelection({id:row.id,virtual:row.virtual,day:start+i})}} title={`${cell.taskIds.length} 项任务；预计 ${cell.hours.toFixed(1)} 小时；容量 ${cell.capacity} 小时；${cell.missingEstimates} 项未估算`}>
      {mode === 'tasks' ? cell.taskIds.length || '—' : mode === 'hours' ? cell.taskIds.length ? `${cell.hours.toFixed(1)}h` : '—' : cell.capacity ? `${Math.round(cell.hours / cell.capacity * 100)}%` : cell.hours ? '超载' : '—'}{mode !== 'tasks' && cell.missingEstimates > 0 && <small>待估算 {cell.missingEstimates}</small>}
    </button></td>)}</tr>)}</tbody></table></div>
    {!allRows.length && <div className="workspace-empty">暂无人员和任务</div>}
    <div className="view-note">红色表示已估算工时超过容量。未估算工时不计为零工作量；请点击日期格补充估算。未分配任务没有人员容量。</div>
    {selected.length > 0 && <div className="view-card"><div className="view-heading"><h3>{selection&&dayString(selection.day)} · {selectedName} · 当日任务</h3><button onClick={() => setSelection(null)}>关闭</button></div>{selected.map(id => { const task = tasks.find(t => t.id === id); return task && <div className="load-task" key={id}><button onClick={() => onTask(id)}>{task.name}</button><span>{selectedName}</span>{!virtualSelection&&settings?.workloadMode==='duration'&&selectedName&&selectedName!=='未分配'&&<span>{capacityInSpan(task,settings,resources.find(r=>r.name===selectedName)??{name:selectedName,hoursPerDay:8})} 小时（自动计算）</span>}{!virtualSelection&&settings?.workloadMode!=='duration'&&meta[id]?.people&&<span>{meta[id].people?.find(p=>p.username===selectedName)?.hours??0} 小时（任务总分配）</span>}{!virtualSelection&&(settings?.workloadMode!=='duration'||selectedName==='未分配')&&!meta[id]?.people&&<label>预计工时 <input key={`${id}-${meta[id]?.effortHours}`} aria-label={`${task.name}预计工时`} type="number" min="0" max="100000" step="0.5" placeholder="未估算" defaultValue={meta[id]?.effortHours ?? ''} disabled={readOnly || !onEstimate} onBlur={e => { const hours = e.target.value === '' ? null : Number(e.target.value); if (hours !== (meta[id]?.effortHours ?? null) && (hours === null || Number.isFinite(hours) && hours >= 0 && hours <= 100000)) onEstimate?.(id, hours) }} /></label>}</div> })}</div>}
  </section>
}
