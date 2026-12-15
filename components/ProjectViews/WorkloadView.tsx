'use client'
import { useMemo, useState } from 'react'
import {exportWorkspaceTable} from '@/lib/client/exportWorkspaceTable'
import type { VirtualAllocation } from '@/lib/teamWorkspace'
import type { Task } from '@/types'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import Link from 'next/link'
import type { LoadMember } from '@/lib/workloadCalendar'
import { resourceWorkload, overCapacity } from '@/lib/resourceWorkload'
import { prettyHours } from '@/lib/workloadReport'
import { WORKLOAD_MODES } from '@/lib/projectSettings'
import { dayNumber, dayString, type TaskMeta, type Resource } from '@/lib/projectWorkspace'
import { getTodayYmd } from '@/lib/statusDatePolicy'
function projectHours(value:number) {
  const n=prettyHours(value)
  return Number.isInteger(n)?n.toFixed(1):String(n)
}
export default function WorkloadView({ tasks, meta, projectId, members, allowGlobal, resources=[], statusDate, onTask, onEstimate, onAllocate, allocations=[], readOnly = false }: {
  projectId:string; members:LoadMember[]; allowGlobal:boolean
  onAllocate?:(task:Task,element:HTMLElement)=>void; allocations?:VirtualAllocation[]; tasks: Task[]; meta: Record<string, TaskMeta>; resources?: Resource[]; statusDate: string | null; onTask: (id: string) => void; onEstimate?: (id: string, hours: number | null) => void; readOnly?: boolean
}) {
  const { settings } = useScheduleOptions()
  const [anchor, setAnchor] = useState<string | null>(null), [mode, setMode] = useState('tasks'), [selection, setSelection] = useState<{id:string;day:number}|null>(null)
  const [days,setDays]=useState(14),[query,setQuery]=useState(''),[over,setOver]=useState(false)
  const start = dayNumber(anchor ?? statusDate ?? getTodayYmd()) ?? 0
  const rows = useMemo(()=>resourceWorkload({scope:'project',tasks,allocations,start,days,
    projects:[{id:projectId,name:'当前项目',resources,members,task_meta:meta,project_settings:settings}]}),
    [tasks,allocations,start,days,projectId,resources,members,meta,settings])
  const [pickTask,setPickTask]=useState('')
  const allRows=rows.filter(row=>row.name.toLowerCase().includes(query.trim().toLowerCase())&&
    (!over||row.kind!=='unassigned'&&row.cells.some(overCapacity)))
  const displayName=(row:typeof rows[number])=>row.name+(row.kind==='virtual'?' · 虚拟资源':
    row.kind==='legacy'&&rows.some(x=>x.kind==='member'&&x.name===row.name)?' · 未关联':'')
  const selectedRow=selection&&allRows.find(r=>r.key===selection.id)
  const selected=selection&&selectedRow?selectedRow.projects.flatMap(g=>g.tasks)
    .filter(load=>load.byDay[selection.day-start]!==undefined):[]
  return <section className="view-panel workload-view" aria-label="工作负载">
    <div className="view-heading"><div><h2>工作负载</h2><p>仅当前项目 · {settings ? WORKLOAD_MODES[settings.workloadMode] + ' · ' + (settings.resourceCalendar ? '使用资源日历' : '使用项目工作周') : '自动分摊以工作日为准。'}
      {allowGlobal&&<Link className="open-global-load" href="/dashboard?view=load" target="_blank" rel="noopener">查看跨项目工作负载 ↗</Link>}</p></div><select aria-label="负载统计方式" value={mode} onChange={e => setMode(e.target.value)}><option value="tasks">任务数</option><option value="hours">预计工时</option><option value="percent">容量占比</option></select></div>
    <div className="view-controls"><button onClick={() => setAnchor(dayString(start - days))}>上一周期</button><input aria-label="工作负载起始日期" type="date" value={dayString(start)} onChange={e => e.target.value && setAnchor(e.target.value)} /><button onClick={() => setAnchor(dayString(start + days))}>下一周期</button><button onClick={() => setAnchor(null)}>回到参考日期</button>
      <select aria-label="工作负载周期" value={days} onChange={e=>setDays(Number(e.target.value))}>{[7,14,30].map(n=><option key={n} value={n}>{n} 天</option>)}</select>
      <input type="search" aria-label="搜索资源" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索人员或虚拟资源"/>
      <label><input type="checkbox" checked={over} onChange={e=>setOver(e.target.checked)}/> 仅超载</label>
      <button onClick={()=>void exportWorkspaceTable('工作负载',['资源',...Array.from({length:days},(_,i)=>dayString(start+i))],allRows.map(r=>[displayName(r),...r.cells.map(c=>mode==='tasks'?c.taskIds.length:mode==='hours'?+c.hours.toFixed(2):r.kind==='unassigned'?'—':c.capacity?Math.round(100*c.hours/c.capacity)+'%':c.hours?'超载':'—')]))}>导出 Excel</button></div>
    {onAllocate&&!readOnly&&<div className="resource-tools"><label>分配人员 <select value={pickTask} onChange={e=>setPickTask(e.target.value)}><option value="">选择任务</option>{tasks.map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select></label><button disabled={!pickTask} onClick={e=>{const t=tasks.find(t=>t.id===pickTask);if(t)onAllocate(t,e.currentTarget)}}>设置人员工时</button></div>}
    <div className="load-table-scroll"><table className="workspace-table load-table"><thead><tr><th>人员</th>{Array.from({ length: days }, (_, i) => <th key={i}>{dayString(start + i).slice(5)}<small>{['日','一','二','三','四','五','六'][new Date((start+i)*86400000).getUTCDay()]}</small></th>)}</tr></thead><tbody>{allRows.map(row => <tr key={row.key} data-load-key={row.key}><th>{displayName(row)}</th>{row.cells.map((cell, i) => <td key={i}><button className={`load-cell ${row.kind!=='unassigned'&&overCapacity(cell) ? 'is-overloaded' : cell.taskIds.length ? 'has-work' : ''}`} disabled={!cell.taskIds.length} onClick={() => {setSelection({id:row.key,day:start+i})}} title={`${cell.taskIds.length} 项任务；预计 ${projectHours(cell.hours)} 小时；容量 ${cell.capacity} 小时；${cell.missingEstimates} 项未估算`}>
      {mode === 'tasks' ? cell.taskIds.length || '—' : mode === 'hours' ? cell.taskIds.length ? `${projectHours(cell.hours)}h` : '—' : row.kind==='unassigned' ? '—' : cell.capacity ? `${Math.round(cell.hours / cell.capacity * 100)}%` : cell.hours ? '超载' : '—'}{mode !== 'tasks' && cell.missingEstimates > 0 && <small>待估算 {cell.missingEstimates}</small>}
    </button></td>)}</tr>)}</tbody></table></div>
    {!allRows.length && <div className="workspace-empty">暂无人员和任务</div>}
    <div className="view-note">红色表示已估算工时超过容量。未估算工时不计为零工作量；请点击日期格补充估算。未分配任务没有人员容量。</div>
    {selection&&selectedRow&&selected.length>0&&<div className="view-card">
      <div className="view-heading">
        <h3>{dayString(selection.day)} · {displayName(selectedRow)} · 当日任务</h3>
        <button onClick={()=>setSelection(null)}>关闭</button>
      </div>
      {selected.map(load=>{
        const task=load.task,id=task.id
        const daily=load.byDay[selection.day-start]
        const estimate=selectedRow.kind!=='virtual'&&!meta[id]?.people?.length&&
          (settings?.workloadMode!=='duration'||selectedRow.kind==='unassigned')
        return <div className="load-task" key={id}>
          <button onClick={()=>onTask(id)}>{task.name}</button>
          <span>{daily==null?'待估算':'当天 '+prettyHours(daily)+' 小时'}{load.manual?'（按天分配）':load.stale?'（排期已变，待核对）':''}</span>
          {estimate?<label>预计工时 <input key={`${id}-${meta[id]?.effortHours}`} aria-label={`${task.name}预计工时`}
            type="number" min="0" max="100000" step="0.01" placeholder="未估算" defaultValue={meta[id]?.effortHours ?? ''}
            disabled={readOnly || !onEstimate} onBlur={e=>{
              const hours=e.target.value===''?null:Number(e.target.value)
              if(hours!==(meta[id]?.effortHours??null)&&e.target.validity.valid)onEstimate?.(id,hours)
            }}/></label>:load.total!==null&&<span>共 {prettyHours(load.total)} 小时{settings?.workloadMode==='duration'?'（自动计算）':''}</span>}
          {onAllocate&&!readOnly&&<button onClick={e=>onAllocate(task,e.currentTarget)}>设置人员工时</button>}
        </div>
      })}
    </div>}
  </section>
}
