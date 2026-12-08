'use client'
import {useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import type {Task} from '@/types'
import {taskDays,workingDays,type TaskMeta} from '@/lib/projectWorkspace'
import {teamRequest,postTeam} from '@/lib/client/teamRequest'
export type Member={id:string;username:string;role:string}
export type AllocationTarget={task:Task;left:number;bottom:number}
type Pending={userId:string;hours:number}
const round=(hours:number)=>Math.round(hours*100)/100
export default function PeopleAllocationPicker({target,meta,members,canAdd,project,busy,error,onSave,onReload,onClose}:{
  target:AllocationTarget;meta?:TaskMeta;members:Member[];canAdd:boolean;project:string;busy:boolean;error:string
  onSave:(people:Pending[])=>Promise<boolean>;onReload:()=>void;onClose:()=>void
}){
  const initial=members.find(m=>m.username===target.task.assignee)
  const [selected,setSelected]=useState<Pending[]>(()=>meta?.people??(initial?[{userId:initial.id,hours:meta?.effortHours??0}]:[]))
  const [search,setSearch]=useState(''),[extra,setExtra]=useState<Member[]|null>(null),[message,setMessage]=useState(''),[adding,setAdding]=useState(false)
  const dialog=useRef<HTMLDivElement>(null)
  const span=taskDays(target.task)
  const days=span?(workingDays(span.start,span.end)||span.end-span.start+1):0
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.stopPropagation();onClose()}}
    const outside=(e:MouseEvent)=>{if(!dialog.current?.contains(e.target as Node))onClose()}
    document.addEventListener('keydown',key,true);document.addEventListener('mousedown',outside)
    return()=>{document.removeEventListener('keydown',key,true);document.removeEventListener('mousedown',outside)}
  },[onClose])
  function setHours(id:string,value:number){
    setSelected(prev=>[...prev.filter(p=>p.userId!==id),{userId:id,hours:round(value)}])
  }
  async function loadExtra(){
    try{const directory=await teamRequest<{members:Member[]}>('/api/teams');setExtra(directory.members);setMessage('')}
    catch(e){setMessage((e as Error).message)}
  }
  async function addMember(m:Member){
    setAdding(true)
    try{await postTeam('/api/users/projects',{userId:m.id,projectId:project});onReload();setExtra(null);setHours(m.id,0)}
    catch(e){setMessage((e as Error).message)}finally{setAdding(false)}
  }
  const available=extra?.filter(m=>!members.some(old=>old.id===m.id))
  const top=Math.max(8,Math.min(target.bottom+2,window.innerHeight-280))
  return createPortal(<div ref={dialog} className="allocation-picker" role="dialog" aria-label={'分配人员 · '+target.task.name}
    style={{top,left:Math.max(8,Math.min(target.left,window.innerWidth-570)),maxHeight:window.innerHeight-top-8}}>
    <div className="view-heading"><strong>人员 · {target.task.name}</strong><button aria-label="关闭分配面板" onClick={onClose}>×</button></div>
    <input type="search" aria-label="搜索项目成员" placeholder="搜索项目成员" value={search} onChange={e=>setSearch(e.target.value)}/>
    <form onSubmit={async e=>{e.preventDefault();if(await onSave(selected.filter(p=>members.some(m=>m.id===p.userId))))onClose()}}>
      {members.filter(m=>m.username.toLowerCase().includes(search.toLowerCase())).map(m=>{
        const person=selected.find(p=>p.userId===m.id)
        return <div key={m.id} className="allocation-person"><label><input type="checkbox" checked={!!person} onChange={e=>e.target.checked?setHours(m.id,0):setSelected(prev=>prev.filter(p=>p.userId!==m.id))}/>
          <i>{m.username.slice(0,1).toUpperCase()}</i>{m.username}</label>
          <label><input aria-label={m.username+'每天工时'} disabled={!person||!days} type="number" min="0" max="24" step=".01" value={days&&person?round(person.hours/days):0}
            onChange={e=>setHours(m.id,Number(e.target.value)*days)}/> 小时/天</label>
          <label><input aria-label={m.username+'总工时'} disabled={!person} type="number" min="0" max={days?Math.min(100000,days*24):100000} step=".01" value={person?.hours??0}
            onChange={e=>setHours(m.id,Number(e.target.value))}/> 时</label><small>{days?days+' 天':'未排期'}</small></div>
      })}
      {!members.length&&<p>暂无项目成员</p>}
      {available&&<div className="resource-tools">{available.map(m=><button type="button" key={m.id} disabled={adding} onClick={()=>addMember(m)}>添加 {m.username}</button>)}{!available.length&&'全部团队成员均已加入项目'}</div>}
      {(message||error)&&<p role="alert">{message||error} <button type="button" onClick={onReload}>重新加载</button></p>}
      <footer>{canAdd&&<button type="button" disabled={busy||adding} onClick={loadExtra}>＋ 添加更多人员</button>}
        <button type="submit" disabled={busy||adding}>好的</button></footer>
    </form>
  </div>,document.body)
}
