'use client'
import {useState,useEffect} from 'react'
import Link from 'next/link'
import type {Project,Task} from '@/types'
import {teamRequest} from '@/lib/client/teamRequest'
import {resourceCost,type VirtualAllocation} from '@/lib/teamWorkspace'
import type {Resource,TaskMeta} from '@/lib/projectWorkspace'
import {computeTimeBasedPercent,computeProjectProgressPercent} from '@/lib/projectProgress'
import {getTodayYmd} from '@/lib/statusDatePolicy'
import WorkloadView from '../ProjectViews/WorkloadView'
interface OverviewData {
  projects:(Project&{resources:Resource[]|null;task_meta:Record<string,TaskMeta>|null})[]
  tasks:Task[];allocations:VirtualAllocation[];time:{project_id:string;minutes:number}[]
}
export default function Overview({view,projects}:{view:'mine'|'load'|'reports';projects:Project[]}) {
  const [filter,setFilter]=useState(''),[search,setSearch]=useState(''),[page,setPage]=useState(0)
  const [data,setData]=useState<OverviewData|null>(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0)
  useEffect(()=>{
    let current=true;setData(null);setError('')
    teamRequest<OverviewData>('/api/workspace/overview?'+new URLSearchParams({view,project:filter}))
      .then(d=>current&&setData(d)).catch(e=>current&&setError(e.message));return()=>{current=false}
  },[view,filter,refresh])
  const resources=new Map<string,Resource>()
  for(const p of data?.projects??[])for(const resource of p.resources??[]){
    const prior=resources.get(resource.name)
    if(!prior||prior.hoursPerDay>resource.hoursPerDay)resources.set(resource.name,resource)
  }
  const meta=Object.assign({},...(data?.projects??[]).map(p=>p.task_meta??{}))
  const visible=data?.tasks.filter(t=>t.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()))??[]
  const taskUrl=(t:Task)=>'/projects/'+t.project_id+'?task='+t.id
  return <section><div className="resource-tools"><label>项目 <select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}><option value="">全部项目</option>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    {view==='mine'&&<input type="search" aria-label="搜索我的任务" placeholder="搜索我的任务" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/>}<button onClick={()=>setRefresh(n=>n+1)}>刷新</button></div>
    {error&&<p role="alert">{error}</p>}{!error&&!data&&<p>正在读取…</p>}
    {data&&view==='mine'&&<><table className="workspace-table"><thead><tr><th>任务名称</th><th>所属项目</th><th>完成日期</th><th>状态日期进度</th></tr></thead><tbody>{visible.slice(page*50,page*50+50).map(t=>{const p=data.projects.find(p=>p.id===t.project_id);return <tr key={t.id}><td><Link href={taskUrl(t)}>{t.name}</Link></td><td>{p?.name}</td><td>{t.end_date?.slice(0,10)||'未安排'}</td><td>{computeTimeBasedPercent(t,p?.status_date)}%</td></tr>})}</tbody></table>
      {!visible.length&&<p className="workspace-empty">当前团队没有符合条件的已分配任务</p>}{visible.length>50&&<div className="resource-tools"><button disabled={!page} onClick={()=>setPage(page-1)}>上一页</button><button disabled={(page+1)*50>=visible.length} onClick={()=>setPage(page+1)}>下一页</button></div>}</>}
    {data&&view==='reports'&&<table className="workspace-table"><thead><tr><th>项目</th><th>状态日期</th><th>进度</th><th>任务数</th><th>已记录工时</th><th>虚拟资源预算</th></tr></thead><tbody>{data.projects.map(p=>{
      const tasks=data.tasks.filter(t=>t.project_id===p.id),ids=new Set(tasks.map(t=>t.id))
      const cost=data.allocations.filter(a=>a.project_id===p.id&&a.task_id&&ids.has(a.task_id)).reduce((sum,a)=>sum+resourceCost(a.kind,a.rate,a.quantity),0)
      return <tr key={p.id}><td><Link href={'/projects/'+p.id}>{p.name}</Link></td><td>{p.status_date?.slice(0,10)||'未设置'}</td><td>{computeProjectProgressPercent(tasks,p.status_date)}%</td><td>{tasks.length}</td><td>{+((data.time.find(t=>t.project_id===p.id)?.minutes??0)/60).toFixed(2)} 小时</td><td>{cost.toFixed(2)} 元</td></tr>})}</tbody></table>}
    {data&&view==='load'&&<WorkloadView tasks={data.tasks} allocations={data.allocations} resources={[...resources.values()]} meta={meta} statusDate={getTodayYmd()} readOnly onTask={id=>{const t=data.tasks.find(t=>t.id===id);if(t)window.location.assign(taskUrl(t))}}/>}
  </section>
}
