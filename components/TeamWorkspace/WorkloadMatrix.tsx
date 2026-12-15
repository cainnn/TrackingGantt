'use client'
import {Fragment,memo,useState} from 'react'
import Link from 'next/link'
import {dayNumber,dayString} from '@/lib/workloadDays'
import {getTodayYmd} from '@/lib/statusDatePolicy'
import {type LoadPeriod,type PersonLoad,type ProjectLoad,type TaskLoad} from '@/lib/resourceWorkload'
import {dateCaption,loadValue,prettyHours,resourceInfo,subtotal,summary,taskHref,type LoadMetric} from '@/lib/workloadReport'
import type {LoadSelectionDetail} from './WorkloadDetail'
import WorkspaceIcon from '../WorkspaceIcon'

function Header({start,periods,weekly,today}:{start:number;periods:LoadPeriod[];weekly:boolean;today:number}){
  const months:{title:string;count:number}[]=[]
  for(const p of periods){
    const date=new Date((start+p.from)*86400000)
    const title=date.getUTCFullYear()+' 年 '+(date.getUTCMonth()+1)+' 月'
    const last=months.at(-1)
    if(last?.title===title)last.count++
    else months.push({title,count:1})
  }
  return <thead>
    <tr><th rowSpan={2} className="wl-name">人员与资源</th><th rowSpan={2} className="wl-total">合计</th>
      {months.map(m=><th key={m.title} colSpan={m.count} title={m.title}><span>{m.title}</span></th>)}
    </tr>
    <tr>{periods.map(p=>{
      const day=start+p.from, begin=dayString(day), end=dayString(start+p.to-1)
      const weekday=new Date(day*86400000).getUTCDay()
      const current=today>=day&&today<start+p.to
      return <th key={day} className={current?'wl-today':!weekly&&[0,6].includes(weekday)?'wl-weekend':''} title={dateCaption(start,p,true)}>
        <strong>{weekly?begin.slice(5).replace('-','/')+' – '+end.slice(5).replace('-','/'):begin.slice(8)}</strong>
        <small>{weekly?(current?'本周':(p.to-p.from)+' 天'):current?'今天':'周'+'日一二三四五六'[weekday]}</small>
      </th>
    })}</tr>
  </thead>
}

const Cells=memo(function Cells({row,periods,start,metric,select,group,task,today}:{
  row:PersonLoad;periods:LoadPeriod[];start:number;metric:LoadMetric;select:(s:LoadSelectionDetail)=>void
  group?:ProjectLoad;task?:TaskLoad;today:number
}){
  const free=row.kind==='unassigned'
  return <>{[{from:0,to:periods.at(-1)!.to},...periods].map((period,i)=>{
    const total=subtotal(row,period,group,task)
    const value=loadValue(total,metric,free)
    const has=total.taskIds.length>0
    const over=total.overDays.length>0
    const current=i>0&&today>=period.from+start&&today<period.to+start
    const label=total.taskIds.length+' 项任务 · '+prettyHours(total.hours)+' 小时'+(!free?' · 容量 '+prettyHours(total.capacity)+' 小时':'')+
      (over?' · '+total.overDays.map(d=>dayString(start+d)).join('、')+' 超载':'')+(total.missingEstimates?' · '+total.missingEstimates+' 项待估算':'')
    const name=task?.task.name??group?.name??row.name
    const state=over?'is-overloaded':!has?(!total.capacity&&!free?'no-capacity':'empty'):total.missingEstimates&&!total.hours?'unestimated':
      group||free?'detail-work':total.hours>=total.capacity-1e-7&&total.hours>0?'at-capacity':'has-work'
    return <td key={i} className={(i?'':'wl-total ')+(current?'wl-current':'')}>
      <button type="button" className={'load-cell '+state} disabled={!has||!!task}
        data-hours={prettyHours(total.hours)} data-capacity={prettyHours(total.capacity)}
        aria-label={name+' '+dateCaption(start,period)+' '+label}
        title={name+' · '+dateCaption(start,period,true)+'\n'+label}
        onClick={()=>select({key:row.key,period,project:group?.id})}>
        <span>{value===''?'—':value}{metric==='hours'&&typeof value==='number'&&<small>h</small>}</span>
        {over&&<em>{period.to-period.from>1?total.overDays.length+'天超载':'+'+prettyHours(total.hours-total.capacity)+'h'}</em>}
        {!over&&total.missingEstimates>0&&value!=='待估算'&&<em>待估 {total.missingEstimates}</em>}
      </button>
    </td>
  })}</>
})

interface Props {
  rows:PersonLoad[];periods:LoadPeriod[];weekly:boolean;metric:LoadMetric;start:number
  expanded:Set<string>;toggle:(id:string)=>void;select:(d:LoadSelectionDetail)=>void
}
const taskBatch=50
function ProjectTasks({row,group,shared}:{
  row:PersonLoad;group:ProjectLoad;shared:Pick<Props,'start'|'periods'|'metric'|'select'>&{today:number}
}){
  const [visible,show]=useState(taskBatch)
  const linkAccount=row.kind==='legacy'&&group.canAllocate
  return <>
    {group.tasks.slice(0,visible).map(t=>
      <tr key={t.task.id} className="wl-task-row" data-load-task={t.task.id}>
        <th scope="row" className="wl-name">
          <Link href={taskHref(t.task,linkAccount)} title={t.task.name} className="wl-task"
            target={linkAccount?'_blank':undefined} rel="noopener" prefetch={false}>
            <b>{t.task.name}</b>
            {linkAccount?<small className="wl-connect">关联 ↗</small>:
              (!t.byDay.length||t.stale||t.manual)&&<small>{!t.byDay.length?'未排期':t.stale?'待核对':'按天'}</small>}
          </Link>
        </th>
        <Cells {...shared} row={row} group={group} task={t}/>
      </tr>
    )}
    {group.tasks.length>visible&&<tr className="wl-more">
      <th className="wl-name">
        <button type="button" onClick={()=>show(n=>n+taskBatch)} aria-label={'显示更多'+group.name+'的任务'}>
          更多任务 · {visible}/{group.tasks.length}
        </button>
      </th>
      <td colSpan={shared.periods.length+1}>小计与导出包含全部 {group.tasks.length} 项任务</td>
    </tr>}
  </>
}

export default function WorkloadMatrix({rows,periods,weekly,metric,start,expanded,toggle,select}:Props){
  const [closed,setClosed]=useState<Set<string>>(new Set())
  const today=dayNumber(getTodayYmd())!
  const shared={periods,start,metric,select,today}
  return <div className="wl-scroll" tabIndex={0} role="region" aria-label="可横向滚动的工作负载表">
    <table className={'load-table wl-grid'+(weekly?' by-week':'')} aria-label="分项目工作负载">
      <Header start={start} periods={periods} weekly={weekly} today={today}/>
      <tbody>{rows.map(row=>{
        const open=expanded.has(row.key)
        const total=summary(row,{from:0,to:periods.at(-1)!.to})
        const mobileValue=loadValue(total,metric,row.kind==='unassigned')
        const projects=row.projects.filter(g=>g.tasks.length)
        return <Fragment key={row.key}>
          <tr data-load-key={row.key} className={'wl-summary-row'+(open?' is-open':'')}>
            <th scope="row" className="wl-name">
              <button type="button" className="wl-person" aria-label={(open?'收起':'展开')+row.name+'的项目'} aria-expanded={open}
                disabled={!projects.length} onClick={()=>toggle(row.key)} title={row.name+' · '+resourceInfo(row)}>
                <WorkspaceIcon name={open?'down':'right'} size={14}/>
                <i className={'wl-avatar '+row.kind}>{row.kind==='virtual'?<WorkspaceIcon name="load" size={15}/>:row.kind==='unassigned'?'?':Array.from(row.name)[0]}</i>
                <span><b>{row.name}</b><small>{resourceInfo(row)}</small>
                  {mobileValue!==''&&<small className={'wl-mobile-total'+(total.overDays.length?' wl-conflict':'')}>合计 {mobileValue}{metric==='hours'&&typeof mobileValue==='number'?'h':''}</small>}
                </span>
              </button>
            </th>
            <Cells {...shared} row={row}/>
          </tr>
          {open&&projects.map(g=>{
            const key=row.key+'@'+g.id
            return <Fragment key={g.id}>
              <tr data-load-project={g.id} className="wl-project-row">
                <th scope="row" className="wl-name">
                  <button type="button" aria-expanded={!closed.has(key)} title={g.name} className="wl-branch"
                    onClick={()=>setClosed(previous=>{
                      const next=new Set(previous)
                      if(next.has(key))next.delete(key);else next.add(key)
                      return next
                    })}>
                    <WorkspaceIcon name={closed.has(key)?'right':'down'} size={14}/>
                    <WorkspaceIcon name="folder" size={15}/><b>{g.name}</b><small>{g.tasks.length}</small>
                  </button>
                </th>
                <Cells {...shared} group={g} row={row}/>
              </tr>
              {!closed.has(key)&&<ProjectTasks row={row} group={g} shared={shared}/>}
            </Fragment>
          })}
        </Fragment>
      })}</tbody>
    </table>
  </div>
}
