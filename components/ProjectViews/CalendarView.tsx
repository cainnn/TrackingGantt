'use client'
import { useMemo, useState } from 'react'
import type { Task } from '@/types'
import { assignedNames, calendarTasks, dayNumber, dayString, type WorkspaceData } from '@/lib/projectWorkspace'
import { calendarDay } from '@/lib/workCalendar'
import type { WorkCalendar } from '@/lib/projectSettings'
import { calendarWeeks } from '@/lib/calendarWeeks'
import { getTodayYmd } from '@/lib/statusDatePolicy'
import type { TaskTarget } from '@/lib/client/useCreateProjectTask'
import CreateViewTask from './CreateViewTask'

export default function CalendarView({calendar,meta,tasks,statusDate,disabled,onTask,create,todayMarker}:{
  calendar?:WorkCalendar
  todayMarker:boolean
  meta:WorkspaceData['taskMeta'];tasks:Task[];statusDate:string|null;disabled:boolean
  onTask:(id:string)=>void;create:(name:string,target:TaskTarget)=>void
}) {
  const [anchor,setAnchor]=useState<string|null>(null),[week,setWeek]=useState(false)
  const [day,setDay]=useState<number|null>(null),[adding,setAdding]=useState(false)
  const reference=(statusDate||getTodayYmd()).slice(0,10),date=anchor||reference
  const first=dayNumber(week?date:date.slice(0,7)+'-01')!
  const start=first-(new Date(first*86400000).getUTCDay()+6)%7
  const weeks=useMemo(()=>calendarWeeks(tasks,start,week?1:6),[tasks,start,week])
  const dayTasks=useMemo(()=>day===null?[]:calendarTasks(tasks,day),[tasks,day])
  function navigate(value:string|null){setAnchor(value);setDay(null);setAdding(false)}
  function move(n:number){
    if(week){navigate(dayString(first+n*7));return}
    const d=new Date(first*86400000);d.setUTCMonth(d.getUTCMonth()+n);navigate(d.toISOString().slice(0,10))
  }
  return <section className="view-panel calendar-panel" aria-label="任务日历">
    <div className="view-heading"><h2>{week?dayString(start)+' — '+dayString(start+6):date.slice(0,7)} · 任务日历</h2>
      <div className="view-controls"><select aria-label="日历范围" value={week?'week':'month'} onChange={e=>{setWeek(e.target.value==='week');setDay(null);setAdding(false)}}><option value="month">月</option><option value="week">周</option></select>
        <button onClick={()=>move(-1)}>{week?'上周':'上月'}</button><input aria-label="日历日期" type="date" value={date} onChange={e=>e.target.value&&navigate(e.target.value)}/>
        <button onClick={()=>move(1)}>{week?'下周':'下月'}</button><button onClick={()=>navigate(null)}>{statusDate&&!todayMarker?'定位状态日期':'定位今天'}</button></div>
    </div>
    {day!==null&&<section className="calendar-agenda view-card" aria-label="当日安排"><div className="view-heading"><h3>{dayString(day)} · {dayTasks.length} 项任务</h3>
      <div className="view-controls">{!disabled&&!adding&&<button onClick={()=>setAdding(true)}>＋ 添加任务</button>}<button onClick={()=>setDay(null)}>关闭</button></div></div>
      {adding&&<CreateViewTask label="任务名称" disabled={disabled} onCreate={name=>create(name,{date:dayString(day)})} onCancel={()=>setAdding(false)}/>}
      {dayTasks.map(t=><button className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>{t.name} · {assignedNames(t,meta[t.id]).join('、')||'未分配'}</button>)}</section>}
    <div className="calendar-scroll"><div className="calendar-sheet">
      <div className="calendar-week">{['一','二','三','四','五','六','日'].map(d=><span key={d}>周{d}</span>)}</div>
      {weeks.map((bars,w)=>{
        const firstDay=start+w*7, limit=week?Infinity:3
        return <div key={firstDay} className="calendar-week-row">
          {Array.from({length:7},(_,i)=>{
            const n=firstDay+i,dateText=dayString(n),more=bars.filter(b=>b.lane>=limit&&b.left<=i&&b.right>=i).length
            const rest = calendar && !calendarDay(calendar, n)
            return <button key={n} data-rest-day={rest || undefined} title={rest ? dateText + ' · 项目休息日' : undefined} className={'calendar-cell'+(dateText===reference&&statusDate?' status-day':'')+(dateText.slice(0,7)!==date.slice(0,7)?' other-month':'')}
              aria-label={dateText+' 当日任务'} aria-pressed={day===n} style={{gridColumn:i+1,gridRow:'1'}} onClick={()=>{setDay(n);setAdding(false)}}>
              {Number(dateText.slice(8))}{dateText===reference&&statusDate&&<small>{todayMarker?'今天':'状态日期'}</small>}{more>0&&<small>＋{more}</small>}</button>
          })}
          {bars.filter(b=>b.lane<limit).map(({task,left,right,lane})=><button key={task.id} className="calendar-span" data-milestone={task.is_milestone || undefined} title={task.name}
            style={{gridColumn:(left+1)+' / '+(right+2),gridRow:lane+2,borderColor:meta[task.id]?.color ?? undefined}} onClick={()=>onTask(task.id)}>
            {task.is_milestone?'◆ ':''}{task.name}</button>)}
        </div>
      })}
    </div></div>
  </section>
}
