'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import TaskRegister from './TeamWorkspace/TaskRegister'
import {boardStage,leafTasks,BOARD_STAGES} from '@/lib/projectWorkspace'
import Link from 'next/link'
import type { Project, Task } from '@/types'
import { authFetch } from '@/lib/client/authFetch'
import { isHourlyProject } from '@/lib/projectPrecision'
import { waitingTaskIds, computeProjectProgressPercent, progressBasis, progressDate } from '@/lib/projectProgress'
import { dayNumber, dayString, PROJECT_HEALTH, type TaskMeta, type Resource } from '@/lib/projectWorkspace'
import CrossProjectWorkload from './TeamWorkspace/CrossProjectWorkload'
interface Portfolio { id:string; name:string; description:string; project_ids:string[]; revision:number }
interface PortfolioDetail { allocations:import('@/lib/teamWorkspace').VirtualAllocation[];  portfolio:Portfolio; projects:(Project & {task_meta?:Record<string,TaskMeta>;resources?:Resource[]})[]; tasks:Task[] }
export default function PortfolioManager({projects,readOnly}:{projects:Project[];readOnly:boolean}) {
  const selectable = projects.filter(project=>project.project_right!=='limited')
  const [list,setList]=useState<Portfolio[]>([]),[selected,setSelected]=useState<string|null>(null),[detail,setDetail]=useState<PortfolioDetail|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[tab,setTab]=useState('summary')
  const [refreshing,setRefreshing]=useState(false)
  const [expanded,setExpanded]=useState<string[]>([])
  const [editing,setEditing]=useState<Portfolio|null|undefined>(undefined),[name,setName]=useState(''),[description,setDescription]=useState(''),[ids,setIds]=useState<string[]>([]),[search,setSearch]=useState(''),[reload,setReload]=useState(0)
  const read=useCallback(async(path:string)=>{const r=await authFetch(path);const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error??'请求失败');return j.value},[])
  useEffect(()=>{let cancelled=false;setLoading(true);read('/api/portfolios').then(v=>{if(!cancelled){setList(v);setError('')}}).catch(e=>!cancelled&&setError(e.message)).finally(()=>!cancelled&&setLoading(false));return()=>{cancelled=true}},[read,reload])
  useEffect(()=>{
    if(!selected){setDetail(null);setRefreshing(false);return}
    let cancelled=false
    setRefreshing(true);setDetail(old=>old?.portfolio.id===selected?old:null)
    read('/api/portfolios/'+selected).then(v=>{if(!cancelled){setDetail(v);setError('')}})
      .catch(e=>{if(!cancelled){setDetail(null);setError(e.message)}})
      .finally(()=>{if(!cancelled)setRefreshing(false)})
    return()=>{cancelled=true}
  },[read,selected,reload])
  const open=(f:Portfolio|null)=>{setEditing(f);setName(f?.name??'');setDescription(f?.description??'');setIds(f?.project_ids??[])}
  const save=async(e:React.FormEvent)=>{e.preventDefault();if(busy)return;setBusy(true);try{const r=await authFetch(editing?`/api/portfolios/${editing.id}`:'/api/portfolios',{method:editing?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,description,projectIds:ids,revision:editing?.revision})});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error??'保存失败');setEditing(undefined);setReload(n=>n+1);if(!editing)setSelected(j.value.id)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
  const remove=async(f:Portfolio)=>{if(!confirm(`删除组合「${f.name}」？组合内项目和任务不会删除。`))return;setBusy(true);try{const r=await authFetch(`/api/portfolios/${f.id}`,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:f.revision})});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error??'删除失败');setSelected(null);setReload(n=>n+1)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
  const stats=useMemo(()=>detail?.projects.map(p=>{const tasks=detail.tasks.filter(t=>t.project_id===p.id),dates=tasks.flatMap(t=>[t.start_date,t.end_date]).filter((x):x is string=>!!x).sort();return {...p,progress:computeProjectProgressPercent(tasks,progressDate(p.status_date,isHourlyProject(p.time_granularity)),p.progress_mode,p.project_settings,waitingTaskIds(p.task_meta)),first:dates[0]??p.start_date,last:dates.at(-1)??p.end_date}})??[],[detail])
  const starts=stats.map(p=>dayNumber(p.first)).filter((x):x is number=>x!==null),ends=stats.map(p=>dayNumber(p.last)).filter((x):x is number=>x!==null),first=starts.length?Math.min(...starts):0,last=ends.length?Math.max(...ends):first,span=Math.max(1,last-first+1)
  const meta=Object.assign({},...detail?.projects.map(p=>p.task_meta??{})??[]) as Record<string,TaskMeta>
  return <section className="portfolio-manager"><div className="view-heading"><div><h2>项目组合</h2><p>将多个项目放在同一个组合中，查看状态、进度和跨项目人员负载。组合属于当前账号。</p></div>{!readOnly&&<button className="view-primary" onClick={()=>open(null)}>＋ 创建项目组合</button>}</div>{error&&<div role="alert" className="view-error">{error}<button onClick={()=>setReload(n=>n+1)}>重新加载</button></div>}
    {editing!==undefined&&<form className="view-card portfolio-form" onSubmit={save}><h3>{editing?'编辑项目组合':'创建项目组合'}</h3><label>名称<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} /></label><label>说明<textarea maxLength={2000} value={description} onChange={e=>setDescription(e.target.value)} /></label><fieldset><legend>包含项目</legend>{selectable.length!==projects.length&&<p className="directory-note">仅可添加能查看全部任务的项目。受限项目请在「所有项目」中打开。</p>}{selectable.map(p=><label key={p.id}><input type="checkbox" checked={ids.includes(p.id)} onChange={e=>setIds(e.target.checked?[...ids,p.id]:ids.filter(x=>x!==p.id))} />{p.name}</label>)}</fieldset><div className="view-controls"><button className="view-primary" disabled={busy} type="submit">{busy?'保存中…':'保存组合'}</button><button type="button" disabled={busy} onClick={()=>setEditing(undefined)}>取消</button></div></form>}
    <div className="view-controls"><input type="search" aria-label="搜索项目组合" placeholder="搜索组合…" value={search} onChange={e=>setSearch(e.target.value)} /></div>{loading?<p role="status">加载组合…</p>:<div className="portfolio-cards">{list.filter(f=>f.name.includes(search)).map(f=><button className={`view-card ${selected===f.id?'selected':''}`} key={f.id} onClick={()=>setSelected(f.id)}><h3>{f.name}</h3><p>{f.project_ids.length} 个可访问项目</p><p>{f.description||'暂无说明'}</p></button>)}</div>}{!loading&&!list.length&&<div className="workspace-empty">暂无项目组合</div>}
    {selected&&!detail&&!error&&<p role="status">加载组合详情…</p>}{detail&&<div className="portfolio-detail"><div className="view-heading"><h2>{detail.portfolio.name}</h2>{!readOnly&&<div className="view-controls"><button disabled={busy} onClick={()=>{const f=list.find(f=>f.id===selected);if(f)open(f)}}>编辑组合</button><button disabled={busy} onClick={()=>void remove(detail.portfolio)}>删除组合</button></div>}</div><nav className="portfolio-tabs">{[['summary','项目汇总'],['timeline','组合时间轴'],['list','任务列表'],['workload','跨项目工作负载'],['dashboard','仪表盘']].map(([k,l])=><button aria-current={tab===k?'page':undefined} key={k} onClick={()=>setTab(k)}>{l}</button>)}</nav>
      {tab==='summary'&&<><div className="overview-metrics">{Object.entries(PROJECT_HEALTH).map(([k,v])=><div key={k}><span>{v.label}</span><strong>{stats.filter(p=>(p.health_status??'none')===k).length}</strong></div>)}</div><div className="load-table-scroll"><table className="workspace-table"><thead><tr><th>项目</th><th>状态</th><th>进度</th><th>进度依据</th><th>开始</th><th>预计完成</th></tr></thead><tbody>{stats.map(p=><tr key={p.id}><td><Link href={`/projects/${p.id}`}>{p.name}</Link></td><td><span className="health-label" style={{background:PROJECT_HEALTH[p.health_status??'none'].color,color:PROJECT_HEALTH[p.health_status??'none'].text}}>{PROJECT_HEALTH[p.health_status??'none'].label}</span></td><td>{p.progress}%</td><td>{progressBasis(p)}</td><td>{p.first?.slice(0,10)||'未安排'}</td><td>{p.last?.slice(0,10)||'未安排'}</td></tr>)}</tbody></table></div><p className="view-note">各项目按所选模式汇总进度。这里只显示你有权查看的项目。</p></>}
      {tab==='timeline'&&<div className="view-card"><div className="view-heading"><h3>项目时间轴</h3><span>{starts.length?`${dayString(first)} — ${dayString(last)}`:'暂无排期'}</span></div>{stats.map(p=>{const s=dayNumber(p.first),e=dayNumber(p.last);return <div key={p.id}><div className="portfolio-timeline-row"><button aria-expanded={expanded.includes(p.id)} onClick={()=>setExpanded(old=>old.includes(p.id)?old.filter(x=>x!==p.id):[...old,p.id])}>{expanded.includes(p.id)?'−':'＋'} {p.name}</button><div>{s!==null&&e!==null?<Link href={`/projects/${p.id}`} title={`${p.first} → ${p.last}`} style={{left:`${(s-first)/span*100}%`,width:`${Math.max(1,(e-s+1)/span*100)}%`,background:PROJECT_HEALTH[p.health_status??'none'].color}}><i style={{width:`${p.progress}%`}} /><span>{p.progress}%</span></Link>:<span>未安排日期</span>}</div></div>{expanded.includes(p.id)&&detail.tasks.filter(t=>t.project_id===p.id).map(t=>{
        const s=dayNumber(t.start_date),e=dayNumber(t.end_date)
        return <div className="portfolio-timeline-row portfolio-task-row" key={t.id}><Link href={'/projects/'+p.id+'?task='+t.id}>{t.task_code} {t.name}</Link><div>
          {s!==null&&e!==null&&<Link title={t.name} href={'/projects/'+p.id+'?task='+t.id} style={{left:(s-first)/span*100+'%',width:Math.max(.4,(e-s+1)/span*100)+'%',background:'#47a8b5'}}/>}</div></div>
      })}</div>})}</div>}
      {tab==='list'&&<TaskRegister refresh={()=>setReload(n=>n+1)} projects={detail.projects} tasks={detail.tasks} meta={meta}/>}
      {tab==='dashboard'&&<div className="portfolio-dashboard">{stats.map(p=>{
        const tasks=leafTasks(detail.tasks.filter(t=>t.project_id===p.id))
        const at=progressDate(p.status_date,isHourlyProject(p.time_granularity))
        const stages=tasks.map(t=>boardStage(t,meta,at,p.progress_mode,p.project_settings))
        return <article key={p.id} className="view-card"><Link href={'/projects/'+p.id}><h3>{p.name}</h3></Link>
          <p>{progressBasis(p)} · 进度 {p.progress}%</p><progress max={100} value={p.progress}/>
          <div>{Object.entries(BOARD_STAGES).map(([k,v])=><span key={k}>{v} {stages.filter(s=>s===k).length}　</span>)}</div>
          <small>{tasks.length} 项任务 · {tasks.filter(t=>t.is_milestone).length} 个里程碑</small></article>})}</div>}
      {tab==='workload'&&<CrossProjectWorkload key={detail.portfolio.id} projects={detail.projects} tasks={detail.tasks}
        allocations={detail.allocations} refresh={()=>setReload(n=>n+1)} refreshing={refreshing}/>}
    </div>}
  </section>
}
