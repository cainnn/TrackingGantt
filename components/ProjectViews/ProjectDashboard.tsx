'use client'
import { useBenefit } from '@/lib/client/useBenefit'
import { useAppSelector } from '@/store/hooks'
import WorkspaceIcon from '../WorkspaceIcon'
import {useEffect,useState} from 'react'
import type {ProgressMode, Task,PlanBaseline} from '@/types'
import {teamRequest} from '@/lib/client/teamRequest'
import {waitingTaskIds, computeProjectProgressPercent} from '@/lib/projectProgress'
import { projectBudget } from '@/lib/projectBudget'
import { estimatedHours, taskEfforts } from '@/lib/effort'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import {assignedNames,boardStage,workspaceProgress,type WorkspaceData} from '@/lib/projectWorkspace'
import {LIST_STAGES,listAssignees} from '@/lib/projectTaskList'
import {taskScheduleVariance} from '@/lib/planBaseline'

type Metrics = {showCost:boolean;allocations?:import('@/lib/teamWorkspace').VirtualAllocation[];allTime:boolean;costs:Record<string,number>;labor:Record<string,number>;minutes:Record<string,number>;projectMinutes:number}
export default function Dashboard({settings,meta,tasks,statusDate,progressMode,baseline,onTask,projectId,live,revision}:{
  settings?: import('@/lib/projectSettings').ProjectSettings | null
  meta:WorkspaceData['taskMeta'];tasks:Task[];statusDate:string|null; progressMode:ProgressMode;baseline?:PlanBaseline|null;onTask:(id:string)=>void;projectId:string;live:boolean;revision:number
}) {
  const showHours=useBenefit('time')
  const projectViewer=useAppSelector(s=>!!s.auth.user?.viewProjectId)
  const [metrics,setMetrics]=useState<Metrics|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0)
  const [drill,setDrill]=useState<{kind:'stage'|'owner'|'progress';key:string}|null>(null)
  const date=progressMode==='manual'?undefined:statusDate?.slice(0,10)
  useEffect(()=>{
    let current=true
    setMetrics(null);setError('')
    if(live)teamRequest<Metrics>('/api/workspace/dashboard?'+new URLSearchParams({project:projectId,...(date?{date}:{})}))
      .then(v=>{if(current)setMetrics(v)}).catch(e=>{if(current)setError(e.message)})
    return ()=>{current=false}
  },[projectId,date,revision,live,retry])
  const projectProgress=computeProjectProgressPercent(tasks,statusDate,progressMode,settings,waitingTaskIds(meta)), base=new Map(baseline?.tasks.map(t=>[t.id,t])??[])
  const delayed=tasks.filter(t=>base.has(t.id)&&(taskScheduleVariance(t,base.get(t.id)!).finish??0)>0)
  const milestones=tasks.filter(t=>t.is_milestone).sort((a,b)=>(a.end_date||'').localeCompare(b.end_date||''))
  const progress={waiting:'未开始',active:'进行中',done:'已完成'}
  const groups:{stage:Map<string,Task[]>;owner:Map<string,Task[]>;progress:Map<string,Task[]>}={stage:new Map(),owner:new Map(),progress:new Map()}
  function add(map:Map<string,Task[]>,key:string,t:Task){const group=map.get(key);if(group)group.push(t);else map.set(key,[t])}
  const {workspace,members} = useScheduleOptions()
  const totals = metrics?.showCost&&metrics.allocations ? projectBudget(tasks, meta, settings, metrics.allocations) : metrics
  let budget=0,estimated=0,actual=0,unknown=0
  for(const t of tasks){
    const entry=meta[t.id],p=workspaceProgress(t,meta,statusDate,progressMode,settings)
    add(groups.progress,p>=100?'done':p>0?'active':'waiting',t)
    add(groups.stage,boardStage(t,meta,statusDate,progressMode,settings),t)
    const owners=assignedNames(t,entry)
    for (const n of owners.length?owners:['未分配']) add(groups.owner,n,t)
    const effort = taskEfforts(t,entry,workspace?.resources ?? [],members).map(p => estimatedHours(t,settings,p))
    if(effort.every(n => n == null) && !totals?.labor[t.id])unknown++
    estimated+=effort.reduce<number>((sum,n)=>sum+(n??0),0)+(totals?.labor[t.id]??0)
    budget+=totals?.costs[t.id]??0
    actual+=metrics?.minutes[t.id]??0
  }
  function bars(kind:keyof typeof groups,labels:Record<string,string>){
    return Object.entries(labels).map(([key,label])=>{
      const count=groups[kind].get(key)?.length??0
      return <button className="dashboard-bar" data-stage={kind === "owner" ? undefined : key} key={key} title={label} disabled={!count} onClick={()=>setDrill({kind,key})}>
        <span>{label}</span><div><i style={{width:count/Math.max(1,tasks.length)*100+'%'}}/></div><strong>{count}</strong></button>
    })
  }
  const details=drill?groups[drill.kind].get(drill.key)??[]:[]
  const title=drill?.kind==='stage'?LIST_STAGES[drill.key as keyof typeof LIST_STAGES]:drill?.kind==='progress'?progress[drill.key as keyof typeof progress]:drill?.key
  const hours=(value:number)=>Number(value.toFixed(2))+' 小时'
  return <section className="view-panel metrics-view" aria-label="项目仪表盘"><div className="view-heading"><h2>项目仪表盘</h2></div>
    <div className="overview-metrics metrics-summary">
      <div>
        <span>项目进度</span><strong>{projectProgress}%</strong>
        <svg width="54" height="54" viewBox="0 0 44 44" className="metric-ring" aria-hidden="true">
          <circle cx="22" cy="22" r="18" stroke="#dce9ff" />
          <circle cx="22" cy="22" r="18" stroke="currentColor" strokeDasharray={projectProgress + ' 100'}
            pathLength={100} transform="rotate(-90 22 22)" />
        </svg>
      </div>
      <div data-stage="active">
        <span>进行中 / 总任务</span><strong>{groups.progress.get('active')?.length??0} / {tasks.length}</strong>
        <WorkspaceIcon name="time" size={22} />
      </div>
      <div data-stage="done">
        <span>已完成</span><strong>{groups.progress.get('done')?.length??0}</strong>
        <WorkspaceIcon name="select" size={22} />
      </div>
      <div>
        <span>完成日期偏离基线</span><strong>{baseline?delayed.length:'—'}</strong>
        <WorkspaceIcon name="calendar" size={22} />
      </div>
    </div>
    {error&&<p role="alert">{error} <button onClick={()=>setRetry(n=>n+1)}>重新加载统计</button></p>}
    {live&&showHours&&<div className="overview-metrics metrics-resources">{metrics?.showCost&&<div><span>{settings?.autoBudget === false ? '手动预算' : '资源预算'}</span><strong>{metrics?(budget/100).toLocaleString('zh-CN',{style:'currency',currency:'CNY'}):'—'}</strong></div>}
      <div><span>已估算工时</span><strong>{metrics?hours(estimated):'—'}</strong>{metrics&&unknown>0&&<small>{unknown} 项任务待估算</small>}</div>
      {!projectViewer&&<><div><span>{metrics&&!metrics.allTime?'我的':''}{date?'截至状态日期的任务工时':'已记录任务工时'}</span><strong>{metrics?hours(actual/60):'—'}</strong></div>
      <div><span>{metrics&&!metrics.allTime?'我的':''}未关联任务的项目工时</span><strong>{metrics?hours(metrics.projectMinutes/60):'—'}</strong></div></>}</div>}
    {drill&&<div className="view-card"><div className="view-heading"><h3>{title} · {details.length} 项任务</h3><button onClick={()=>setDrill(null)}>关闭</button></div>
      {details.map(t=><button className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>{t.name} · {listAssignees(t,meta[t.id]).join('、')||'未分配'}</button>)}</div>}
    <div className="dashboard-panels"><div className="view-card"><h3>任务进度分布</h3>{bars('progress',progress)}</div>
      <div className="view-card"><h3>看板流程状态</h3>{bars('stage',LIST_STAGES)}</div>
      <div className="view-card"><h3>人员任务分布</h3>{bars('owner',Object.fromEntries([...groups.owner.keys()].map(n=>[n,n])))}</div>
<div className="view-card"><h3>里程碑</h3>{milestones.length?milestones.map(t=><button className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>◆ {t.name} · {t.end_date?.slice(0,10)||'未安排'} · {workspaceProgress(t,meta,statusDate,progressMode,settings)}%</button>):<p>暂无里程碑</p>}</div><div className="view-card"><h3>基线偏差关注</h3>{baseline?delayed.length?delayed.slice(0,50).map(t=><button className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>{t.name} · 当前完成 {t.end_date?.slice(0,10)}</button>):<p>没有完成日期延后的任务</p>:<p>{projectViewer?'该项目暂未设置固定基线。':'请在甘特图的「更多工具 → 基线设置」中设定固定基线。'}</p>}</div>
    </div></section>
}
