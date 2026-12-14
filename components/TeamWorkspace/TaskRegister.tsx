'use client'
import WorkspaceIcon from '../WorkspaceIcon'
import {useMemo,useState} from 'react'
import Link from 'next/link'
import type {Project,Task} from '@/types'
import {BOARD_STAGES,boardStage,leafTasks,type TaskMeta} from '@/lib/projectWorkspace'
import { isHourlyProject } from '@/lib/projectPrecision'
import {computeTaskProgress,progressDate} from '@/lib/projectProgress'
import {exportWorkspaceTable} from '@/lib/client/exportWorkspaceTable'

export default function TaskRegister({projects,tasks,meta,personal=false}:{projects:Pick<Project,'id'|'name'|'status_date'|'time_granularity'|'progress_mode'|'project_settings'>[];tasks:Task[];meta:Record<string,TaskMeta>;personal?:boolean}) {
  const [search,setSearch]=useState(''),[state,setState]=useState(personal?'incomplete':'all'),[milestones,setMilestones]=useState(false)
  const [group,setGroup]=useState('project'),[sort,setSort]=useState('start'),[page,setPage]=useState(0)
  const projectMap=useMemo(()=>new Map(projects.map(p=>[p.id,p])),[projects])
  const rows=useMemo(()=>leafTasks(tasks).flatMap(t=>{
    const p=projectMap.get(t.project_id)
    if(!p || (milestones&&!t.is_milestone))return []
    const at=progressDate(p.status_date,isHourlyProject(p.time_granularity))
    const stage=boardStage(t,meta,at,p.progress_mode,p.project_settings)
    if(state==='incomplete'&&(stage==='done'||stage==='closed'))return []
    if(state!=='all'&&state!=='incomplete'&&state!==stage)return []
    const assignee=meta[t.id]?.people?.map(m=>m.username).join('、')??t.assignee??''
    if(!(t.name+' '+p.name+' '+assignee).toLowerCase().includes(search.trim().toLowerCase()))return []
    const label=group==='project'?p.name:group==='stage'?BOARD_STAGES[stage]:group==='person'?assignee||'未分配':''
    return [{t,project:p.name,label,stage:BOARD_STAGES[stage],assignee,progress:computeTaskProgress(t,at,p.progress_mode,p.project_settings)}]
  }).sort((a,b)=>a.label.localeCompare(b.label,'zh-CN')||(sort==='name'?a.t.name.localeCompare(b.t.name,'zh-CN'):(a.t[sort==='start'?'start_date':'end_date']||'9999').localeCompare(b.t[sort==='start'?'start_date':'end_date']||'9999'))),[tasks,projectMap,meta,milestones,state,search,group,sort])
  const current=Math.min(page,Math.max(0,Math.ceil(rows.length/50)-1))
  const fields=['任务','项目','责任人','状态','开始','完成','完成比例（%）']
  return <section className="task-register"><div className="resource-tools">
    <input type="search" aria-label="搜索任务" placeholder="任务、项目或分配人员" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/>
    <select aria-label="任务状态" value={state} onChange={e=>{setState(e.target.value);setPage(0)}}><option value="incomplete">未完成任务</option><option value="all">全部状态</option>{Object.entries(BOARD_STAGES).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
    <select aria-label="任务分组" value={group} onChange={e=>{setGroup(e.target.value);setPage(0)}}><option value="">不分组</option><option value="project">按项目</option><option value="stage">按状态</option><option value="person">按分配人员</option></select>
    <select aria-label="任务排序" value={sort} onChange={e=>{setSort(e.target.value);setPage(0)}}><option value="start">开始日期</option><option value="end">完成日期</option><option value="name">任务名称</option></select>
    <label><input type="checkbox" checked={milestones} onChange={e=>{setMilestones(e.target.checked);setPage(0)}}/> 仅里程碑</label>
    <button disabled={!rows.length} onClick={()=>void exportWorkspaceTable('任务列表',fields,rows.map(r=>[r.t.name,r.project,r.assignee,r.stage,r.t.start_date||'',r.t.end_date||'',r.progress]))}>导出 Excel</button>
    <span>{rows.length} 项任务</span></div>
    {rows.length > 0 && <div className="load-table-scroll"><table className="workspace-table"><thead><tr>{fields.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{
      rows.slice(current*50,current*50+50).flatMap((r,i)=>{
        const content=[<tr key={r.t.id}><td><Link href={'/projects/'+r.t.project_id+'?task='+r.t.id}>{r.t.is_milestone?'◇ ':''}{r.t.name}</Link></td><td>{r.project}</td><td>{r.assignee||'未分配'}</td><td>{r.stage}</td><td>{r.t.start_date?.slice(0,10)}</td><td>{r.t.end_date?.slice(0,10)}</td><td>{r.progress}%</td></tr>]
        if(group&&(!i||rows[current*50+i-1].label!==r.label)) content.unshift(<tr className="register-group" key={'g'+r.t.id}><th colSpan={7}>{r.label}</th></tr>)
        return content
      })}</tbody></table></div>}
    {!rows.length&&<div className="project-gallery-empty">
      <WorkspaceIcon name="mine" size={34} />
      <p>没有符合条件的任务</p>
      {(search || state !== 'all' || milestones) && <button onClick={() => {
        setSearch(''); setState('all'); setMilestones(false); setPage(0)
      }}>显示全部状态</button>}
    </div>}{rows.length>50&&<div className="resource-tools"><button disabled={!current} onClick={()=>setPage(current-1)}>上一页</button><span>{current+1} / {Math.ceil(rows.length/50)}</span><button disabled={(current+1)*50>=rows.length} onClick={()=>setPage(current+1)}>下一页</button></div>}
  </section>
}
