'use client'
import {useState,useEffect} from 'react'
import TaskRegister from './TaskRegister'
import PersonalTaskDialog from '../PersonalTaskDialog'
import WorkspaceIcon from '../WorkspaceIcon'
import type { CreatedPersonalTask } from '@/lib/personalTask'
import Reports,{type TimeRecord} from './Reports'
import Link from 'next/link'
import type {Project,Task} from '@/types'
import {teamRequest,postTeam} from '@/lib/client/teamRequest'
import type {VirtualAllocation} from '@/lib/teamWorkspace'
import { canSeeBudget } from '@/lib/projectRights'
import { projectBudget } from '@/lib/projectBudget'
import type {Resource,TaskMeta} from '@/lib/projectWorkspace'
import { isHourlyProject } from '@/lib/projectPrecision'
import {progressBasis,progressDate,waitingTaskIds, computeProjectProgressPercent} from '@/lib/projectProgress'
import CrossProjectWorkload from './CrossProjectWorkload'
interface OverviewData {
  notices?:{project_id:string;task_id:string;project_name:string;name:string;assigned_at:string}[]
  projects:(Project&{resources:Resource[]|null;task_meta:Record<string,TaskMeta>|null;can_create_personal_task:boolean})[]
  logs:TimeRecord[];tasks:Task[];allocations:VirtualAllocation[];time:{project_id:string;minutes:number}[]
}
export default function Overview({view,projects,onTaskCreated}:{view:'mine'|'load'|'reports';projects:Project[];onTaskCreated:()=>void}) {
  const [filter,setFilter]=useState(''),[scope,setScope]=useState('mine')
  const [data,setData]=useState<OverviewData|null>(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0)
  const [showNotices,setShowNotices]=useState(false)
  const [refreshing,setRefreshing]=useState(false)
  const [creating,setCreating]=useState(false)
  const [created,setCreated]=useState<CreatedPersonalTask|null>(null)
  useEffect(()=>{
    setShowNotices(false)
    setCreated(null)
    if(view!=='load')setData(null)
  },[view,filter,scope])
  useEffect(()=>{
    if(view!=='mine')return
    function update() {
      if (!document.hidden && !document.querySelector('.assigned-duration[open],.personal-task-dialog[open]')) setRefresh(n=>n+1)
    }
    window.addEventListener('focus',update)
    document.addEventListener('visibilitychange',update)
    const timer=window.setInterval(update,30000)
    return ()=>{
      window.removeEventListener('focus',update)
      document.removeEventListener('visibilitychange',update)
      window.clearInterval(timer)
    }
  },[view])
  useEffect(()=>{
    let current=true
    setRefreshing(true);setError('')
    teamRequest<OverviewData>('/api/workspace/overview?'+new URLSearchParams({view:view==='mine'&&scope==='all'?'choices':view,project:view==='load'?'':filter}))
      .then(d=>current&&setData(d)).catch(e=>{if(current){setData(null);setError(e.message)}})
      .finally(()=>{if(current)setRefreshing(false)})
    return()=>{current=false}
  },[view,filter,refresh,scope])
  async function markRead(ids:string[]){
    try{
      await postTeam('/api/workspace/discussions',{action:'readAssignments',tasks:ids})
      window.dispatchEvent(new Event('discussion-read'))
      setRefresh(n=>n+1)
    }catch(e){setError((e as Error).message)}
  }
  const meta=Object.assign({},...(data?.projects??[]).map(p=>p.task_meta??{}))
  const choices=view==='mine'?data?.projects.filter(p=>p.can_create_personal_task)??[]:[]
  return <section className="team-overview">{view!=='load'&&<div className="resource-tools"><label>项目 <select value={filter} onChange={e=>{setFilter(e.target.value)}}><option value="">全部项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {view==='mine'&&<select aria-label="任务范围" value={scope} onChange={e=>setScope(e.target.value)}><option value="mine">分配给我</option><option value="all">全部可访问任务</option></select>}<button onClick={()=>setRefresh(n=>n+1)}>刷新</button>
    {choices.length>0&&<button type="button" className="personal-task-add" aria-haspopup="dialog"
      onClick={()=>setCreating(true)}><WorkspaceIcon name="plus" size={16}/>新增任务</button>}</div>}
    {creating&&<PersonalTaskDialog projects={choices} onClose={()=>setCreating(false)} onCreated={task=>{
      setCreating(false);setCreated(task);setRefresh(n=>n+1);onTaskCreated()
    }}/>}
    {created&&<p role="status" className="personal-task-created">
      <span>已新增「{created.name}」并分配给你。<Link href={'/projects/'+created.projectId+'?task='+created.id}>在甘特图中查看</Link></span>
      <button type="button" onClick={()=>setCreated(null)}>关闭</button>
    </p>}
    {error&&<p role="alert">{error}</p>}{!error&&!data&&<p>正在读取…</p>}
    {view==='mine'&&!!data?.notices?.length&&<section className="assignment-updates" aria-label="新任务分配">
      <header><strong>新分配给我的任务 · {data.notices.length}</strong>
        {data.notices.length>1&&<button type="button" aria-expanded={showNotices} onClick={()=>setShowNotices(v=>!v)}>
          {showNotices?'收起通知':'展开全部通知'}</button>}
        <button onClick={()=>void markRead(data.notices!.map(n=>n.task_id))}>本页标为已读</button></header>
      <div>{(showNotices?data.notices:data.notices.slice(0,1)).map(n=><div key={n.task_id}>
        <Link href={'/projects/'+n.project_id+'?task='+n.task_id}>{n.name} <small>{n.project_name}</small></Link>
        <button aria-label={'标记已读 '+n.name} onClick={()=>void markRead([n.task_id])}>已读</button>
      </div>)}</div>
    </section>}
    {data&&view==='mine'&&<TaskRegister personal={scope==='mine'} key={scope+filter} createdId={created?.id} canCreate={choices.length>0}
      onShowAllProjects={filter?()=>setFilter(''):undefined} refresh={()=>setRefresh(n=>n+1)} tasks={data.tasks} projects={data.projects} meta={meta}/>}
    {data&&view==='reports'&&<Reports logs={data.logs} allocations={data.allocations} projects={data.projects} tasks={data.tasks}/>}
    {data&&view==='reports'&&<table className="workspace-table"><thead><tr><th>项目</th><th>进度依据</th><th>进度</th><th>任务数</th><th>已记录工时</th><th>项目预算</th></tr></thead><tbody>{data.projects.map(p=>{
      const tasks=data.tasks.filter(t=>t.project_id===p.id)
      const {costs}=projectBudget(tasks,p.task_meta??{},p.project_settings,data.allocations.filter(a=>a.project_id===p.id))
      const cost=Object.values(costs).reduce((sum,cents)=>sum+cents,0)/100
      return <tr key={p.id}><td><Link href={'/projects/'+p.id}>{p.name}</Link></td><td>{progressBasis(p)}</td><td>{computeProjectProgressPercent(tasks,progressDate(p.status_date,isHourlyProject(p.time_granularity)),p.progress_mode,p.project_settings,waitingTaskIds(p.task_meta))}%</td><td>{tasks.length}</td><td>{+((data.time.find(t=>t.project_id===p.id)?.minutes??0)/60).toFixed(2)} 小时</td><td>{canSeeBudget(p.project_right)?cost.toFixed(2)+' 元':'—'}</td></tr>})}</tbody></table>}
    {data&&view==='load'&&<CrossProjectWorkload initialResource={new URLSearchParams(window.location.search).get('resource')}
      projects={data.projects} tasks={data.tasks} allocations={data.allocations}
      refresh={()=>setRefresh(n=>n+1)} refreshing={refreshing}/>}
    {error&&view==='load'&&<button onClick={()=>setRefresh(n=>n+1)}>重新加载</button>}
  </section>
}
