'use client'
import {useEffect,useMemo,useState} from 'react'
import type {Task} from '@/types'
import type {VirtualAllocation} from '@/lib/teamWorkspace'
import {dayNumber,dayString} from '@/lib/workloadDays'
import {getTodayYmd} from '@/lib/statusDatePolicy'
import {exportWorkspaceTable} from '@/lib/client/exportWorkspaceTable'
import {resourceWorkload,workloadPeriods,overCapacity,type LoadProject} from '@/lib/resourceWorkload'
import {prettyHours,resourceInfo,workloadReport,type LoadMetric} from '@/lib/workloadReport'
import WorkloadMatrix from './WorkloadMatrix'
import WorkloadFilter,{type LoadSelection} from './WorkloadFilter'
import WorkloadDetail,{type LoadSelectionDetail} from './WorkloadDetail'
import WorkspaceIcon from '../WorkspaceIcon'

interface Props {
  projects:LoadProject[];tasks:Task[];allocations:VirtualAllocation[]
  refresh?:()=>void;refreshing?:boolean;initialResource?:string|null
}
const monday=(day:number)=>day-((new Date(day*86400000).getUTCDay()+6)%7)
const presetDays=[7,14,30,90]
const maxDate=dayNumber('9999-12-31')!,minDate=dayNumber('1000-01-01')!
const clamp=(d:number)=>Math.max(minDate,Math.min(maxDate,d))
const emptyRange=(day:number,length:number)=>({first:clamp(day),last:clamp(day+length-1),offset:0})

export default function CrossProjectWorkload({projects,tasks,allocations,refresh,refreshing,initialResource}:Props){
  const today=dayNumber(getTodayYmd())!
  const [range,setRange]=useState(()=>emptyRange(monday(today),14))
  const [weekly,setWeekly]=useState(false)
  const [metric,setMetric]=useState<LoadMetric>('hours')
  const [projectIds,setProjectIds]=useState<LoadSelection>(null)
  const [keys,setKeys]=useState<LoadSelection>(()=>initialResource?[initialResource]:null)
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set(initialResource?[initialResource]:[]))
  useEffect(()=>{
    if(!initialResource||keys?.length===1&&keys[0]===initialResource)return
    const url=new URL(window.location.href)
    if(url.searchParams.get('resource')===initialResource){
      url.searchParams.delete('resource')
      window.history.replaceState(window.history.state,'',url.href)
    }
  },[initialResource,keys])
  const [selected,select]=useState<LoadSelectionDetail|null>(null)
  const [query,setQuery]=useState(''),[over,setOver]=useState(false),[active,setActive]=useState(false)
  const [exporting,setExporting]=useState(false),[error,setError]=useState('')
  const totalDays=range.last-range.first+1
  // Page long selections without altering the original dates or daily allocations.
  const windowDays=weekly?364:91
  const start=range.first+range.offset
  const days=Math.min(windowDays,totalDays-range.offset)
  const periods=useMemo(()=>workloadPeriods(start,days,weekly),[start,days,weekly])
  const allowed=useMemo(()=>projects.filter(p=>projectIds===null||projectIds.includes(p.id)),[projects,projectIds])
  const people=useMemo(()=>resourceWorkload({projects:allowed,tasks,allocations,start,days,scope:'workspace'}),
    [allowed,tasks,allocations,start,days])
  const results=useMemo(()=>{
    const term=query.trim().toLowerCase()
    return people.filter(p=>(keys===null||keys.includes(p.key))&&p.name.toLowerCase().includes(term))
      .map(person=>{
        const assigned=person.cells.some(c=>c.taskIds.length)
        const conflicts=person.kind==='unassigned'?0:person.cells.filter(overCapacity).length
        const hours=person.cells.reduce((sum,c)=>sum+c.hours,0)
        return {person,assigned,conflicts,hours}
      })
      .filter(r=>(!over||r.conflicts)&&(!active||r.assigned))
      .sort((a,b)=>Number(b.conflicts>0)-Number(a.conflicts>0)||Number(b.assigned)-Number(a.assigned)||b.hours-a.hours)
  },[people,query,keys,active,over])
  const rows=useMemo(()=>results.map(r=>r.person),[results])
  const hasHours=results.some(r=>r.assigned)
  const nearest=useMemo(()=>{
    if(hasHours||over)return null
    const term=query.trim().toLowerCase()
    let next:number|null=null
    for(const p of people)if(p.nearest!==undefined&&(keys===null||keys.includes(p.key))&&p.name.toLowerCase().includes(term)){
      if(next===null||Math.abs(start-p.nearest)<Math.abs(start-next))next=p.nearest
    }
    return next
  },[people,start,hasHours,over,keys,query])
  const projectCount=keys||query||active||over?new Set(rows.flatMap(r=>r.projects.map(p=>p.id))).size:allowed.length
  const legacy=people.filter(p=>p.kind==='legacy'&&(p.nearest!==undefined||p.projects.some(g=>g.tasks.length)))
  const allOpen=rows.length>0&&rows.every(r=>expanded.has(r.key))
  const selectedPerson=selected&&rows.find(p=>p.key===selected.key)
  const reset=()=>{setQuery('');setProjectIds(null);setKeys(null);setActive(false);setOver(false)}
  function move(n:number){
    if(totalDays>windowDays)setRange({...range,offset:range.offset+n*windowDays})
    else setRange(emptyRange(start+n*days,days))
  }
  async function download(){
    setExporting(true);setError('')
    try{
      const {columns,data}=workloadReport(rows,start,periods,metric)
      const label={hours:'预计工时',percent:'容量占比',tasks:'任务数'}[metric]
      await exportWorkspaceTable('工作负载-'+label+'-'+dayString(start),columns,data)
    }catch{setError('导出失败，请稍后重试。')}finally{setExporting(false)}
  }
  return <section aria-label="跨项目工作负载" className="cross-load workload-view">
    <div className="wl-tools">
      <WorkloadFilter kind="project" title="全部项目" value={projectIds} choices={projects.map(p=>({id:p.id,label:p.name}))}
        onChange={ids=>{setProjectIds(ids);setKeys(null)}}/>
      <WorkloadFilter kind="member" title="全部人员与资源" value={keys}
        choices={people.map(p=>({id:p.key,label:p.name,note:p.kind==='legacy'?resourceInfo(p):resourceInfo(p)+' · '+p.projects.map(g=>g.name).join('、')}))}
        onChange={setKeys}/>
      <label className="wl-search"><WorkspaceIcon name="search" size={15}/>
        <input type="search" aria-label="搜索资源" placeholder="搜索人员或虚拟资源" value={query} onChange={e=>setQuery(e.target.value)}/>
      </label>
      <label className="wl-check"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/>有任务</label>
      <label className="wl-check"><input type="checkbox" checked={over} onChange={e=>setOver(e.target.checked)}/>仅超载</label>
      {(projectIds||keys||query||over||active)&&<button className="wl-link" onClick={reset}>清除筛选</button>}
      <div className="wl-actions">
        {refresh&&<button onClick={refresh} disabled={refreshing}>{refreshing?'刷新中…':'刷新'}</button>}
        <button onClick={download} disabled={!rows.length||exporting}><WorkspaceIcon name="export" size={15}/>{exporting?'导出中…':'导出 Excel'}</button>
      </div>
    </div>
    <div className="wl-tools wl-datebar">
      <div className="wl-date-inputs">
        <button aria-label="上一周期" title="上一周期" disabled={totalDays>windowDays?!range.offset:start<=minDate}
          onClick={()=>move(-1)}><WorkspaceIcon name="right" size={15}/></button>
        <input type="date" aria-label="工作负载起始日期" value={dayString(range.first)} onChange={e=>{
          const day=dayNumber(e.target.value)
          if(day!==null)setRange(emptyRange(clamp(day),totalDays))
        }}/>
        <span>至</span>
        <input type="date" aria-label="工作负载结束日期" value={dayString(range.last)} onChange={e=>{
          const day=dayNumber(e.target.value)
          if(day!==null)setRange({first:Math.min(range.first,clamp(day)),last:clamp(day),offset:0})
        }}/>
        <button aria-label="下一周期" title="下一周期" disabled={totalDays>windowDays?range.offset+days>=totalDays:range.last>=maxDate}
          onClick={()=>move(1)}><WorkspaceIcon name="right" size={15}/></button>
      </div>
      <select aria-label="工作负载周期" value={presetDays.includes(totalDays)?totalDays:''}
        onChange={e=>{if(e.target.value)setRange(emptyRange(range.first,Number(e.target.value)))}}>
        <option value="" disabled>自定义</option>{presetDays.map(n=><option key={n} value={n}>{n} 天</option>)}
      </select>
      <button onClick={()=>setRange(emptyRange(monday(today),7))}>本周</button>
      <div className="wl-metrics">
        <select aria-label="负载统计方式" value={metric} onChange={e=>setMetric(e.target.value as LoadMetric)}>
          <option value="hours">预计工时</option><option value="percent">容量占比</option><option value="tasks">任务数</option>
        </select>
        <div className="wl-switch" role="group" aria-label="工作负载粒度">
          {[false,true].map(mode=><button key={String(mode)} type="button" aria-pressed={mode===weekly}
            onClick={()=>{setWeekly(mode);setRange({...range,offset:0})}}>{mode?'周':'日'}</button>)}
        </div>
      </div>
    </div>
    {error&&<p className="wl-hint" role="alert">{error}</p>}
    {totalDays>windowDays&&<p className="wl-hint">当前显示 {dayString(start)} 至 {dayString(start+days-1)}，使用日期两侧的箭头查看更多。导出范围与当前表格一致。</p>}
    {!!legacy.length&&!keys&&!query&&!over&&<details className="wl-legacy-guide">
      <summary>部分任务只记录了负责人姓名，如何关联到同一成员？</summary>
      <div>未关联的姓名按项目单独统计。请将同一工作区成员加入各项目，再由项目编辑者点击任务名，选中对应账号并保存。
        <button type="button" className="wl-link" onClick={()=>{
          const list=legacy.map(r=>r.key)
          setKeys(list);setActive(false);setExpanded(new Set(list))
        }}>查看未关联姓名</button>
      </div>
    </details>}
    <div className="wl-overview">
      <div aria-live="polite">
        <b>{projectCount}</b> 个项目<span/>
        <b>{rows.filter(r=>r.kind!=='unassigned').length}</b> 项资源<span/>
        已分配 <b>{prettyHours(results.reduce((sum,r)=>sum+(r.person.kind==='unassigned'?0:r.hours),0))}</b> 小时<span/>
        <strong className={results.some(r=>r.conflicts)?'wl-conflict':''}>{results.filter(r=>r.conflicts).length} 项超载</strong>
      </div>
      {!!rows.length&&<button className="wl-link" onClick={()=>setExpanded(allOpen?new Set():new Set(rows.map(p=>p.key)))}>
        <WorkspaceIcon name={allOpen?'collapse':'expand'} size={14}/>{allOpen?'收起全部':'展开全部'}
      </button>}
    </div>
    {!hasHours&&!over&&<div className="wl-hint">当前时段没有匹配的已排期任务。
      {nearest!==null&&nearest!==start&&<button className="wl-link" onClick={()=>setRange(emptyRange(nearest,Math.min(totalDays,windowDays)))}>定位到 {dayString(nearest)}</button>}
    </div>}
    {rows.length?<WorkloadMatrix key={start+'-'+weekly} rows={rows} periods={periods} start={start} weekly={weekly} metric={metric}
      select={select} expanded={expanded} toggle={key=>setExpanded(old=>{const next=new Set(old);if(next.has(key))next.delete(key);else next.add(key);return next})}/>:
      <div className="wl-empty">{over?'所选范围内没有超载的人员或资源':initialResource&&keys?.includes(initialResource)?'在可查看的项目中找不到这个成员或资源。':'没有匹配的人员或资源'}
        <button className="wl-link" onClick={reset}>清除筛选</button></div>}
    <div className="wl-legend">
      <span><i/>有分配</span><span><i/>已满负荷</span><span><i/>当天超载</span>
      <small>仅汇总可访问的任务。展开资源查看项目分配，点击工时查看明细。未排期和待估算任务不计入已分配工时。</small>
    </div>
    {selected&&selectedPerson&&<WorkloadDetail item={selected} start={start} person={selectedPerson} close={()=>select(null)}/>}
  </section>
}
