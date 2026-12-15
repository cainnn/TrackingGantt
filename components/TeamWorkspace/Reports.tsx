'use client'
import {useState} from 'react'
import {exportWorkspaceTable} from '@/lib/client/exportWorkspaceTable'
import type {TaskMeta} from '@/lib/projectWorkspace'
import {canSeeBudget} from '@/lib/projectRights'
import {resourceBudget} from '@/lib/projectBudget'
import {RESOURCE_KINDS,type VirtualAllocation} from '@/lib/teamWorkspace'
import {getTodayYmd} from '@/lib/statusDatePolicy'
import type {Project,Task} from '@/types'
export type TimeRecord={project_id:string; task_name:string|null; username:string|null; entry_date:string; minutes:number; note:string}
export default function Reports({logs,allocations,projects,tasks}:{logs:TimeRecord[];allocations:VirtualAllocation[];projects:(Pick<Project,'id'|'name'|'project_settings'|'project_right'> & {task_meta:Record<string,TaskMeta>|null})[];tasks:Task[]}){
  const hasBudget=projects.some(p=>canSeeBudget(p.project_right))
  const [kind,setKind]=useState('time'),[search,setSearch]=useState(''),[from,setFrom]=useState(()=>getTodayYmd().slice(0,7)+'-01'),[to,setTo]=useState(getTodayYmd)
  const [group,setGroup]=useState('person'),[page,setPage]=useState(0)
  const names=new Map(projects.map(p=>[p.id,p.name])),taskMap=new Map(tasks.map(t=>[t.id,t]))
  const time=kind==='time'||!hasBudget,match=(value:string)=>value.toLowerCase().includes(search.trim().toLowerCase())
  const columns=time?(group==='detail'?['项目','任务','人员','日期','工时（小时）','工作说明']:['人员','记录数','工时（小时）']):['项目','任务','资源','类型','数量','预算（元）']
  let rows:(string|number)[][]
  let total=0
  if(time){
    const visible=logs.filter(l=>(!from||l.entry_date>=from)&&(!to||l.entry_date<=to)&&match([names.get(l.project_id),l.task_name,l.username,l.note].join(' ')))
    total=visible.reduce((s,l)=>s+l.minutes,0)/60
    if(group==='detail')rows=visible.map(l=>[names.get(l.project_id)||'',l.task_name||'整个项目',l.username||'已删除账号',l.entry_date,+(l.minutes/60).toFixed(2),l.note])
    else{
      const groups=new Map<string,{count:number;minutes:number}>()
      for(const l of visible){const key=l.username||'已删除账号',v=groups.get(key)||{count:0,minutes:0};v.count++;v.minutes+=l.minutes;groups.set(key,v)}
      rows=[...groups].sort(([a],[b])=>a.localeCompare(b,'zh-CN')).map(([k,v])=>[k,v.count,+(v.minutes/60).toFixed(2)])
    }
  }else{
    const byProject=new Map(projects.map(p=>[p.id,p]))
    let cents=0
    rows=[]
    for(const a of allocations){
      const project=byProject.get(a.project_id),task=taskMap.get(a.task_id||'')
      if(!project || !canSeeBudget(project.project_right) || project.project_settings?.autoBudget===false || !task || task.project_id!==project.id ||
        !match([project.name,task.name,a.name,RESOURCE_KINDS[a.kind]].join(' ')))continue
      const item=resourceBudget(a,a.quantity,task,project.project_settings)
      cents+=item.cents
      rows.push([project.name,task.name,a.name,RESOURCE_KINDS[a.kind],item.quantity,item.cents/100])
    }
    // Include an entered zero and tasks without resources. Count a manual budget once.
    for(const task of tasks){
      const project=byProject.get(task.project_id)
      if(!project||!canSeeBudget(project.project_right))continue
      if(project.project_settings?.autoBudget!==false) {
        for(const person of project.task_meta?.[task.id]?.people??[]) {
          if(person.convertedCostCents==null||!match([project.name,task.name,person.username,'转交人工'].join(' ')))continue
          cents+=person.convertedCostCents
          rows.push([project.name,task.name,person.username,'转交人工','—',person.convertedCostCents/100])
        }
        continue
      }
      const amount=project.task_meta?.[task.id]?.budgetCents
      if(amount==null || !match([project.name,task.name,'手动预算'].join(' ')))continue
      cents+=amount
      rows.push([project.name,task.name,'—','手动预算','—',amount/100])
    }
    total=cents/100
  }
  const current=Math.min(page,Math.max(0,Math.ceil(rows.length/100)-1))
  return <section className="report-details"><nav className="portfolio-tabs">{[['time','人员工时'],['budget','预算分析']].filter(([k])=>hasBudget||k!=='budget').map(([k,v])=><button key={k} aria-current={kind===k?'page':undefined} onClick={()=>{setKind(k);setPage(0)}}>{v}</button>)}</nav>
    <div className="resource-tools"><input type="search" placeholder="搜索项目、任务或人员" aria-label="搜索报告" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/>
      {time&&<><input type="date" aria-label="报告起始日期" max={to||undefined} value={from} onChange={e=>setFrom(e.target.value)}/><input type="date" aria-label="报告结束日期" min={from||undefined} value={to} onChange={e=>setTo(e.target.value)}/>
      <select aria-label="工时报告格式" value={group} onChange={e=>setGroup(e.target.value)}><option value="person">按人员汇总</option><option value="detail">工时明细</option></select></>}
      <button disabled={!rows.length} onClick={()=>void exportWorkspaceTable(time?'人员工时':'预算分析',columns,rows)}>导出 Excel</button><strong>合计 {+total.toFixed(2)} {time?'小时':'元'}</strong></div>
    <table className="workspace-table"><thead><tr>{columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{rows.slice(current*100,current*100+100).map((r,i)=><tr key={i}>{r.map((c,j)=><td key={j}>{c}</td>)}</tr>)}</tbody></table>
    {!rows.length&&<p className="workspace-empty">当前条件下没有{time?'工时记录':'预算记录'}</p>}
    {rows.length>100&&<div className="resource-tools"><button disabled={!current} onClick={()=>setPage(current-1)}>上一页</button><button disabled={(current+1)*100>=rows.length} onClick={()=>setPage(current+1)}>下一页</button></div>}
  </section>
}
