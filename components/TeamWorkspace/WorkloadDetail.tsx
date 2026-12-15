'use client'
import Link from 'next/link'
import {useEffect,useRef} from 'react'
import {dayString} from '@/lib/workloadDays'
import {overCapacity, type LoadPeriod,type PersonLoad} from '@/lib/resourceWorkload'
import {dateCaption,prettyHours,resourceInfo,subtotal,taskHref} from '@/lib/workloadReport'
import WorkspaceIcon from '../WorkspaceIcon'

export interface LoadSelectionDetail {key:string;period:LoadPeriod;project?:string}

export default function WorkloadDetail({item,person,start,close}:{
  item:LoadSelectionDetail;person:PersonLoad;start:number;close:()=>void
}) {
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const dialog=ref.current!;dialog.showModal();return()=>dialog.close()},[])
  const period=item.period
  const active=item.project&&person.projects.find(p=>p.id===item.project)
  const groups=person.projects.filter(g=>!active||g.id===active.id)
  const total=subtotal(person,period)
  const hasCapacity=person.kind!=='unassigned'
  const weekly=period.to-period.from>1
  const excess=total.overDays.reduce((n,i)=>n+person.cells[i].hours-person.cells[i].capacity,0)
  return <dialog ref={ref} className="wl-detail" aria-label="工作负载明细" onCancel={close}
    onClick={e=>{if(e.target===ref.current)close()}}>
    <div>
      <header>
        <div><span>{resourceInfo(person)}</span><h2>{person.name}</h2></div>
        <button type="button" onClick={close} aria-label="关闭工作负载明细"><WorkspaceIcon name="close"/></button>
      </header>
      <div className="wl-day-note">
        <strong>{dateCaption(start,period,true)}</strong>
        <p>合计 {prettyHours(total.hours)} 小时{hasCapacity&&' / 可用 '+prettyHours(total.capacity)+' 小时'}</p>
        {total.overDays.length>0&&<p className="wl-conflict">{weekly?total.overDays.length+' 天超载，合计超出 ':'超出容量 '}{prettyHours(excess)} 小时</p>}
        {total.missingEstimates>0&&<p>{total.missingEstimates} 项任务待估算</p>}
      </div>
      {weekly&&<div className="wl-day-strip">{person.cells.slice(period.from,period.to).map((cell,i)=>
        <div className={hasCapacity&&overCapacity(cell)?'wl-conflict':''} key={i}>
          <small>{dayString(start+period.from+i).slice(5)}</small><b>{prettyHours(cell.hours)}h</b>
          {hasCapacity&&overCapacity(cell)&&<span>+{prettyHours(cell.hours-cell.capacity)}h</span>}
        </div>
      )}</div>}
      {person.kind==='legacy'&&<p className="wl-hint">此任务只记录了姓名。若要汇总到成员名下，请打开任务，在分配面板明确选择对应成员。</p>}
      {active&&<p className="wl-hint">以下只列出「{active.name}」的任务，上方为所选项目的合计。</p>}
      {groups.map(g=>{
        const value=subtotal(person,period,g)
        if(!value.taskIds.length)return null
        return <section key={g.id}>
          <h3><WorkspaceIcon name="folder" size={16}/><span>{g.name}</span><strong>{prettyHours(value.hours)} 小时</strong></h3>
          {g.tasks.map(load=>{
            const contribution=subtotal(person,period,g,load)
            if(!contribution.taskIds.length)return null
            return <Link key={load.task.id} href={taskHref(load.task,person.kind==='legacy'&&g.canAllocate)}
              target={person.kind==='legacy'&&g.canAllocate?'_blank':undefined} rel="noopener" className="wl-detail-task">
              <span>{load.task.name}
                <small>{load.manual?'按天分配':load.stale?'排期已变，当前自动分摊':'自动分摊'}{load.total!=null?' · 任务总计 '+prettyHours(load.total)+' 小时':''}</small>
                {weekly&&<small>{load.byDay.slice(period.from,period.to).map((v,i)=>v==null?'':dayString(start+period.from+i).slice(5)+' '+prettyHours(v)+'h').filter(Boolean).join('　')}</small>}
              </span>
              <strong>{contribution.missingEstimates?'待估算':prettyHours(contribution.hours)+' 小时'}</strong>
              <WorkspaceIcon name="right" size={15}/>
            </Link>
          })}
        </section>
      })}
    </div>
  </dialog>
}
