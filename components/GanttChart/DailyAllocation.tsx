'use client'

import {useMemo,useState} from 'react'
import type {Task} from '@/types'
import type {Resource} from '@/lib/projectWorkspace'
import {dayString,taskDays,workday} from '@/lib/workloadDays'
import {sumDailyHours,type DailyHours} from '@/lib/workloadCalendar'
import {automaticSplit,overCapacity} from '@/lib/resourceWorkload'
import {useScheduleOptions} from '@/lib/client/useScheduleOptions'
import {allocationCalendar,capacityPerDay} from '@/lib/effort'
import {calendarDay} from '@/lib/workCalendar'

interface Props {
  task:Task
  person:Resource
  hours:number
  values?:DailyHours
  change:(total:number,values?:DailyHours)=>void
}
const pageSize=7

export default function DailyAllocation({task,person,hours,values,change}:Props){
  const {settings}=useScheduleOptions()
  const [open,setOpen]=useState(false)
  const [offset,setOffset]=useState(0)
  const span=taskDays(task)
  const length=span?span.end-span.start+1:0
  const stale=!!span&&!!values&&Object.keys(values).some(date=>date<dayString(span.start)||date>dayString(span.end))
  // Avoid constructing a decades-long draft just to display seven inputs.
  const blank=!values&&hours>0&&length>3660
  const split=useMemo(()=>values??(!open||blank?{}:automaticSplit(task,person,hours,settings)),
    [open,blank,task,person,hours,settings,values])
  const clear=()=>{change(hours);setOpen(false);setOffset(0)}
  if(!span||task.is_milestone||stale)return values?<div className="daily-allocation">
    <p role="alert">原来的逐日工时与当前排期不符。请先恢复自动分摊，再调整各天工时。</p>
    <button type="button" onClick={clear}>恢复自动分摊</button>
  </div>:null
  const calendar=settings&&allocationCalendar(settings,person)
  const limit=settings?capacityPerDay(settings,person):person.hoursPerDay
  const count=Math.min(pageSize,length-offset)
  const days=Array.from({length:count},(_,i)=>span.start+offset+i)
  const label=person.name+'按天分配'
  function update(date:string,raw:string){
    const next={...split}
    if(raw==='')delete next[date]
    else next[date]=Number(raw)
    change(sumDailyHours(next),next)
  }
  return <div className="daily-allocation">
    <div className="daily-tools">
      <button type="button" aria-expanded={open} aria-label={label} onClick={()=>setOpen(!open)}>
        {open?'收起':values?'已按天分配':'按天分配'} {open?'⌃':'⌄'}</button>
      {values&&<button type="button" onClick={clear}>恢复自动分摊</button>}
      {open&&<output>合计 {hours} 小时</output>}
    </div>
    {open&&<div className="daily-editor" role="group" aria-label={person.name+'的逐日工时'}>
      <header>
        <b>{dayString(days[0])}{count>1?' 至 '+dayString(days[count-1]):''}</b>
        {length>pageSize&&<>
          <button type="button" disabled={!offset} onClick={()=>setOffset(offset-pageSize)}>前 7 天</button>
          <button type="button" disabled={offset+count>=length} onClick={()=>setOffset(offset+pageSize)}>后 7 天</button>
        </>}
      </header>
      <div className="daily-fields">
        {days.map(day=>{
          const date=dayString(day)
          const weekday=new Date(day*86400000).getUTCDay()
          const working=calendar?calendarDay(calendar,day):workday(day,person.workdays)
          const capacity=working?limit:0
          const value=split[date]
          const over=overCapacity({capacity,hours:value??0})
          return <label className={over?'is-excess':!working?'is-off':''} key={date}>
            <span>{date.slice(5)}<small>周{'日一二三四五六'[weekday]}</small></span>
            <input type="number" aria-label={person.name+' '+date+'工时'} min="0" max="24" step=".01"
              value={value??''} placeholder="0" onChange={e=>update(date,e.target.value)}/>
            <small>{over?'超载':working?'可用 '+capacity+'h':'休息'}</small>
          </label>
        })}
      </div>
      <p>{blank?'任务跨度超过十年。修改后只保留手动填写的日期。':
        values?'留空的日期不安排工时。恢复自动分摊会保留总工时。':'修改任意一天后自动合计，未修改的日期沿用当前分摊。'}点击「好的」保存。</p>
    </div>}
  </div>
}
