'use client'
import { useMemo, useState, type ReactNode } from 'react'
import type { Task } from '@/types'
import { assignedNames, calendarTasks, dayNumber, dayString, taskDays, type WorkspaceData } from '@/lib/projectWorkspace'
import { calendarDay } from '@/lib/workCalendar'
import type { WorkCalendar } from '@/lib/projectSettings'
import { calendarWeeks } from '@/lib/calendarWeeks'
import { getTodayYmd } from '@/lib/statusDatePolicy'
import type { TaskTarget } from '@/lib/client/useCreateProjectTask'
import CreateViewTask from './CreateViewTask'
import { useCalendarEdit } from './useCalendarEdit'
import WorkspaceIcon from '../WorkspaceIcon'
import TaskOwnerLabel from '../TaskOwnerLabel'
import './calendar.css'

const short = (s:string|null) => s?.slice(0,16).replace('T',' ').replace(/ 00:00$/,'') || '待排期'

export default function CalendarView({calendar,meta,tasks,statusDate,disabled,onTask,create,todayMarker,filter}:{
  calendar?:WorkCalendar; filter:ReactNode
  todayMarker:boolean
  meta:WorkspaceData['taskMeta'];tasks:Task[];statusDate:string|null;disabled:boolean
  onTask:(id:string)=>void;create:(name:string,target:TaskTarget)=>void
}) {
  const [anchor,setAnchor]=useState<string|null>(null),[week,setWeek]=useState(false)
  const [day,setDay]=useState<number|null>(null),[adding,setAdding]=useState(false)
  const [expanded,setExpanded]=useState(false),[milestones,setMilestones]=useState(false)
  const edit=useCalendarEdit(disabled)
  const today=getTodayYmd(), cutoff=!todayMarker ? statusDate?.slice(0,10) : null
  const date=anchor || cutoff || today
  const first=dayNumber(week?date:date.slice(0,7)+'-01')!
  const start=first-(new Date(first*86400000).getUTCDay()+6)%7
  const shown=useMemo(()=>milestones?tasks:tasks.filter(t=>!t.is_milestone),[tasks,milestones])
  const weeks=useMemo(()=>calendarWeeks(shown,start,week?1:6),[shown,start,week])
  const dayTasks=useMemo(()=>day===null?[]:calendarTasks(shown,day),[shown,day])
  const rest=(n:number)=>!!calendar && !calendarDay(calendar,n)
  const limit=week?Infinity:expanded?15:3
  function navigate(value:string|null) {
    if (value && dayNumber(value)===null) return
    edit.cancel();setAnchor(value);setDay(null);setAdding(false)
  }
  function move(n:number) {
    if(week){navigate(dayString(first+n*7));return}
    const d=new Date(first*86400000)
    d.setUTCMonth(d.getUTCMonth()+n)
    navigate(d.toISOString().slice(0,10))
  }
  const when=(task:Task)=>short(task.start_date)+(task.is_milestone?'':' → '+short(task.end_date))
  const people=(task:Task)=>assignedNames(task,meta[task.id]).join('、')
  const openDay=(n:number,add=false)=>{setDay(n);setAdding(add)}
  return <section className="view-panel calendar-panel" aria-label="任务日历">
    <div className="view-filterbar calendar-tools">
      <div className="calendar-nav">
        <button type="button" aria-label={week?'上周':'上月'} title={week?'上周':'上月'} onClick={()=>move(-1)}><WorkspaceIcon name="right" size={15}/></button>
        <label><strong>{week?dayString(start).slice(5)+' — '+dayString(start+6).slice(5):date.slice(0,4)+'年'+Number(date.slice(5,7))+'月'}</strong>
          <WorkspaceIcon name="down" size={14}/>
          <input aria-label="日历日期" type="date" value={date} onChange={e=>e.target.value&&navigate(e.target.value)}
            onClick={e=>{try{e.currentTarget.showPicker?.()}catch{/* Native date input also works without showPicker. */}}}/>
        </label>
        <button type="button" aria-label={week?'下周':'下月'} title={week?'下周':'下月'} onClick={()=>move(1)}><WorkspaceIcon name="right" size={15}/></button>
      </div>
      <button type="button" title="定位今天" onClick={()=>navigate(today)}>今天</button>
      {cutoff&&<button type="button" className="calendar-cutoff" title={'状态日期 '+cutoff} onClick={()=>navigate(null)}>定位状态日期</button>}
      <select aria-label="日历范围" value={week?'week':'month'} onChange={e=>{setWeek(e.target.value==='week');navigate(date)}}>
        <option value="month">月</option><option value="week">周</option>
      </select>
      {!week&&<button type="button" aria-label="展开日历任务" aria-pressed={expanded} onClick={()=>setExpanded(v=>!v)}>
        <WorkspaceIcon name="list" size={15}/>{expanded?'收起任务':'展开任务'}</button>}
      <label className="calendar-milestones"><input type="checkbox" checked={milestones} onChange={e=>setMilestones(e.target.checked)}/>里程碑</label>
      {filter}
    </div>
    {day!==null && <section className="calendar-agenda" aria-label="当日安排">
      <div className="view-heading">
        <h3>{dayString(day)} · {dayTasks.length} 项任务{rest(day)&&' · 休息日'}</h3>
        <div className="view-controls">
          {!disabled && !adding && !rest(day) && <button type="button" onClick={()=>setAdding(true)}>＋ 添加任务</button>}
          <button type="button" aria-label="关闭当日安排" onClick={()=>setDay(null)}><WorkspaceIcon name="close" size={17}/></button>
        </div>
      </div>
      {adding && !rest(day) && !disabled && <CreateViewTask label="任务名称" disabled={disabled}
        onCreate={name=>create(name,{date:dayString(day)})} onCancel={()=>setAdding(false)}/>}
      {dayTasks.map(t=><button type="button" className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>
        <strong>{t.name}</strong><TaskOwnerLabel names={people(t)}/></button>)}
    </section>}
    <div className="calendar-scroll"><div className="calendar-sheet" data-show-week={week || undefined}>
      <div className="calendar-week">{['一','二','三','四','五','六','日'].map(d=><span key={d}>周{d}</span>)}</div>
      {weeks.map((bars,w)=>{
        const firstDay=start+w*7
        return <div key={firstDay} className="calendar-week-row" data-week-start={firstDay}>
          {Array.from({length:7},(_,i)=>{
            const n=firstDay+i,dateText=dayString(n),more=bars.filter(b=>b.lane>=limit&&b.left<=i&&b.right>=i).length
            const marker=dateText===cutoff?'状态日期':dateText===today?'今天':''
            return <div key={n} data-drop-day={edit.preview?.day===n || undefined} className="calendar-day-head"
              style={{gridColumn:i+1,gridRow:'1'}}>
              <button type="button" data-rest-day={rest(n) || undefined} title={dateText+(rest(n)?' · 项目休息日':'')}
                className={'calendar-cell'+(dateText===cutoff?' status-day':dateText===today?' today-cell':'')+
                  (!week && dateText.slice(0,7)!==date.slice(0,7)?' other-month':'')}
                aria-label={dateText+' 当日任务'} aria-pressed={day===n} onClick={()=>openDay(n)}>
                <b>{Number(dateText.slice(8))}</b>{marker&&<small>{marker}</small>}
                {more>0&&<small className="calendar-overflow">＋{more}</small>}
              </button>
              {!disabled && !rest(n) && <button type="button" className="calendar-new"
                aria-label={dateText+' 添加任务'} title="添加任务" onClick={()=>openDay(n,true)}><WorkspaceIcon name="plus" size={15}/></button>}
            </div>
          })}
          {bars.filter(b=>b.lane<limit).map(({task,left,right,lane})=>{
            const who=people(task), canResize=edit.resizable(task)&&taskDays(task)?.end===firstDay+right
            return <button type="button" key={task.id} className="calendar-span" data-calendar-task={task.id}
              data-milestone={task.is_milestone||undefined} data-movable={edit.editable(task)||undefined}
              data-moving={edit.preview?.task.id===task.id||undefined}
              aria-label={task.name+' · '+when(task)} aria-keyshortcuts={edit.editable(task)?'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight':undefined}
              title={task.name+'\n'+when(task)+'\n'+(who||'未分配')+(edit.editable(task)?'\n拖动或按左右键移动'+(canResize?'，按住 Shift 调整结束日期':''):'')}
              style={{gridColumn:(left+1)+' / '+(right+2),gridRow:lane+2,borderColor:meta[task.id]?.color??undefined}}
              onPointerDown={e=>edit.start(e,task)} onPointerMove={edit.motion} onPointerUp={edit.release}
              onPointerCancel={edit.cancel} onLostPointerCapture={edit.cancel} onKeyDown={e=>edit.key(e,task)}
              onClick={e=>{if (!e.detail || !edit.skipClick.current) onTask(task.id);edit.skipClick.current=false}}>
              <span>{task.is_milestone?'◆ ':''}{task.name}</span>
              {who&&<TaskOwnerLabel names={who}/>}
              {canResize&&<i data-calendar-resize title="拖动调整结束日期"/>}
            </button>
          })}
        </div>
      })}
    </div></div>
    {edit.preview && <div className="calendar-drag-label" role="status"
      style={{left:Math.max(5,Math.min(innerWidth-275,edit.preview.x+12)),top:Math.max(6,edit.preview.y-55)}}>
      <b>{edit.preview.task.name}</b>{when(edit.preview.task)}
    </div>}
  </section>
}
