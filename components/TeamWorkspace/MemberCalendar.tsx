'use client'
import {useEffect,useRef,useState} from 'react'
import {WEEKDAYS} from '@/lib/projectSettings'
import {standardAvailability,type Availability} from '@/lib/workloadCalendar'
import {postTeam} from '@/lib/client/teamRequest'
import type {DirectoryMember} from './MemberControls'

const weekdays=[1,2,3,4,5,6,0]
function schedule(days:number[]) {
  const order=weekdays.filter(day=>days.includes(day))
  if(order.length===7)return '每天'
  if(order.length>2 && order.every((day,i)=>day===weekdays[weekdays.indexOf(order[0])+i]))
    return WEEKDAYS[order[0]]+'至'+WEEKDAYS[order[order.length-1]]
  return order.map(d=>WEEKDAYS[d]).join('、')
}

export default function MemberCalendar({member,onChanged}:{member:DirectoryMember;onChanged:()=>void}){
  const [open,setOpen]=useState(false)
  const calendar=member.calendar??standardAvailability
  return <>
    <button type="button" className="availability-trigger" aria-label={member.username+'的工作日历'} onClick={()=>setOpen(true)}>
      <span>{calendar.hoursPerDay} 小时/天</span>
      <small>{schedule(calendar.workdays)}</small>
    </button>
    {open&&<CalendarEditor member={member} onChanged={onChanged} onClose={()=>setOpen(false)}/>}
  </>
}

function CalendarEditor({member,onChanged,onClose}:{member:DirectoryMember;onChanged:()=>void;onClose:()=>void}){
  const initial=member.calendar??standardAvailability
  const [hours,setHours]=useState(String(initial.hoursPerDay))
  const [days,setDays]=useState(initial.workdays)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const node=dialog.current!;node.showModal();return()=>node.close()},[])
  async function save(calendar:Availability|null){
    if(busy)return
    setBusy(true);setError('')
    try{
      await postTeam('/api/team-directory',{action:'calendar',member:member.id,revision:member.calendarRevision,calendar})
      onChanged();onClose()
    }catch(e){setError((e as Error).message);setBusy(false)}
  }
  return <dialog className="availability-dialog" ref={dialog} aria-label="工作区成员日历"
    onCancel={e=>{e.preventDefault();if(!busy)onClose()}}>
    <form onSubmit={e=>{e.preventDefault();void save({hoursPerDay:Number(hours),workdays:days})}}>
      <header><h3>{member.username} · 工作日历</h3>
        <button type="button" disabled={busy} onClick={onClose} aria-label="关闭工作日历">×</button></header>
      <p>所有项目共用这份可用工时。更改日历不会修改任务日期和已分配的总工时。</p>
      <label>每天可用工时
        <input type="number" min="0" max="24" required step=".01" value={hours} onChange={e=>setHours(e.target.value)}/>
      </label>
      <fieldset><legend>每周工作日</legend><div>{weekdays.map(day=>
        <label key={day}><input type="checkbox" checked={days.includes(day)}
          onChange={e=>setDays(e.target.checked?[...days,day]:days.filter(d=>d!==day))}/><span>{WEEKDAYS[day]}</span></label>
      )}</div></fieldset>
      <output>{days.length?schedule(days)+' · 每周可用 '+Math.round(Number(hours)*days.length*100)/100+' 小时':'请至少选择一个工作日'}</output>
      {error&&<p role="alert">{error}</p>}
      <footer>
        <button type="button" disabled={busy} onClick={()=>{setHours('8');setDays(standardAvailability.workdays)}}>恢复默认</button>
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="primary-action" disabled={busy||!days.length}>{busy?'保存中…':'保存日历'}</button>
      </footer>
    </form>
  </dialog>
}
