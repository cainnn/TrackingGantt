'use client'
import { useBenefit } from '@/lib/client/useBenefit'
import {Fragment,useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import type {Task} from '@/types'
import {taskDays,workingDays,type TaskMeta} from '@/lib/projectWorkspace'
import {projectCandidates,postTeam,type ProjectCandidate} from '@/lib/client/teamRequest'
import {useResourceDirectory} from '@/lib/client/useResourceDirectory'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import { allocationCalendar, capacityInSpan } from '@/lib/effort'
import { resourceQuantity } from '@/lib/projectBudget'
import { workdayCount } from '@/lib/workCalendar'
import { WORKLOAD_MODES } from '@/lib/projectSettings'
import {AccessSelect} from '../TeamWorkspace/MemberControls'
import {quantityUnit} from '@/lib/teamWorkspace'
import {standardAvailability,type LoadMember,type DailyHours} from '@/lib/workloadCalendar'
import DailyAllocation from './DailyAllocation'
type VirtualSelection={id:string;quantity:number;dailyHours?:DailyHours}
export type Member=LoadMember & {role:string}
export type AllocationTarget={task:Task;left:number;bottom:number}
type Pending={userId:string;hours:number;dailyHours?:DailyHours}
const round=(hours:number)=>Math.round(hours*100)/100
export default function PeopleAllocationPicker({target,meta,members,canAdd,project,busy,error,onSave,onReload,onClose}:{
  target:AllocationTarget;meta?:TaskMeta;members:Member[];canAdd:boolean;project:string;busy:boolean;error:string
  onSave:(people:Pending[],virtual?:VirtualSelection[],revision?:number,keepLegacyName?:string)=>Promise<boolean>;onReload:()=>void;onClose:()=>void
}){
  const { settings, workspace } = useScheduleOptions()
  const daily=useBenefit('workload')
  const automatic = settings?.workloadMode === 'duration'
  const legacyName=!meta?.people?target.task.assignee?.trim():undefined
  const [retainLegacy,setRetainLegacy]=useState(true)
  const [selected,setSelected]=useState<Pending[]>(()=>meta?.people??[])
  const [search,setSearch]=useState(''),[extra,setExtra]=useState<ProjectCandidate[]|null>(null),[message,setMessage]=useState(''),[adding,setAdding]=useState(false)
  const directory=useResourceDirectory(project,true)
  const [virtualDraft,setVirtualDraft]=useState<VirtualSelection[]|null>(null)
  const virtual=virtualDraft??directory.data?.assignments.filter(a=>a.task_id===target.task.id).map(a=>({id:a.resource_id,quantity:a.quantity,dailyHours:a.dailyHours??undefined}))??[]
  const resources=directory.data?.resources??[]
  const [access,setAccess]=useState('limited')
  const [added,setAdded]=useState('')
  const dialog=useRef<HTMLDivElement>(null)
  const span=taskDays(target.task)
  const manual=(values?:DailyHours)=>daily&&!automatic&&values&&Object.values(values).some(v=>v!==0)?values:undefined
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.stopPropagation();onClose()}}
    const outside=(e:MouseEvent)=>{if(!dialog.current?.contains(e.target as Node))onClose()}
    document.addEventListener('keydown',key,true);document.addEventListener('mousedown',outside)
    return()=>{document.removeEventListener('keydown',key,true);document.removeEventListener('mousedown',outside)}
  },[onClose])
  function setHours(id:string,value:number,dailyHours?:DailyHours){
    const next={userId:id,hours:round(value),dailyHours}
    setSelected(prev=>prev.some(p=>p.userId===id)?prev.map(p=>p.userId===id?next:p):[...prev,next])
  }
  async function submit(e:React.FormEvent){
    e.preventDefault()
    const people=selected.filter(p=>members.some(m=>m.id===p.userId))
      .map(({userId,hours,dailyHours})=>({userId,hours,dailyHours:manual(dailyHours)}))
    const edited=virtualDraft?.map(a=>({...a,dailyHours:manual(a.dailyHours)}))
    const keep=retainLegacy&&!people.length?legacyName:undefined
    if(keep&&!edited){onClose();return}
    if(await onSave(people,edited,directory.data?.revision,keep))onClose()
  }
  async function loadExtra(){
    try{setExtra(await projectCandidates(project));setMessage('')}
    catch(e){setMessage((e as Error).message)}
  }
  async function addMember(m:ProjectCandidate){
    setAdding(true)
    try{
      await postTeam('/api/team-directory',{action:'grant',members:[m.id],project,access:m.viewer?'view':access})
      onReload();setExtra(null);setMessage('');setAdded(m.username+' 已加入项目。勾选后即可分配任务。')
    }
    catch(e){setMessage((e as Error).message)}finally{setAdding(false)}
  }
  const available=extra?.filter(m=>!members.some(old=>old.id===m.id))
  const [windowSize,resize]=useState(()=>({width:window.innerWidth,height:window.innerHeight}))
  useEffect(()=>{
    const resized=()=>resize({width:window.innerWidth,height:window.innerHeight})
    window.addEventListener('resize',resized)
    return()=>window.removeEventListener('resize',resized)
  },[])
  const top=Math.max(8,Math.min(target.bottom+2,windowSize.height-610))
  return createPortal(<div ref={dialog} className="allocation-picker" role="dialog" aria-label={'分配人员 · '+target.task.name}
    style={{top,left:Math.max(8,Math.min(target.left,windowSize.width-570)),maxHeight:windowSize.height-top-8}}>
    <div className="view-heading"><strong>人员 · {target.task.name}</strong><button aria-label="关闭分配面板" onClick={onClose}>×</button></div>
    <input type="search" aria-label="搜索项目成员" placeholder="搜索项目成员" value={search} onChange={e=>setSearch(e.target.value)}/>
    <form onSubmit={submit}>
      {settings && <p className="view-note">{WORKLOAD_MODES[settings.workloadMode]} · {automatic ? '按工作时段与每日容量计算工时' :
        settings.workloadMode === 'estimate' ? '分配即时保存，排期变化加入计划草稿' : '可按总工时自动分摊，也可按天分配'}</p>}
      {added&&<p role="status" className="view-note">{added}</p>}
      {legacyName&&<div className="allocation-legacy">
        <label><input type="checkbox" aria-label="保留历史责任人" checked={retainLegacy&&!selected.length} disabled={!!selected.length}
          onChange={e=>setRetainLegacy(e.target.checked)}/> 保留历史责任人「{legacyName}」</label>
        <small>{selected.length?'保存后由所选成员接手。':'此姓名尚未关联账号。勾选下方成员才会分配给该账号。'}</small>
      </div>}
      <p className="allocation-heading">团队成员 · 分配不会更改登录或项目权限</p>
      {members.filter(m=>m.username.toLowerCase().includes(search.toLowerCase())).map(m=>{
        const person=selected.find(p=>p.userId===m.id)
        const member=workspace?.resources.find(r=>r.name===m.username) ?? { name:m.username,...(m.calendar??standardAvailability) }
        const days=span && settings ? workdayCount(allocationCalendar(settings,member),span.start,span.end+1) : span?(workingDays(span.start,span.end,member.workdays)||span.end-span.start+1):0
        const hours=automatic ? round(capacityInSpan(target.task,settings,member)) : person?.hours ?? 0
        return <Fragment key={m.id}><div className="allocation-person"><label><input type="checkbox" checked={!!person} onChange={e=>e.target.checked?setHours(m.id,automatic?Math.min(100000,hours):legacyName&&!selected.length?meta?.effortHours??0:0):setSelected(prev=>prev.filter(p=>p.userId!==m.id))}/>
          <i>{m.username.slice(0,1).toUpperCase()}</i>{m.username}</label>
          <label><input aria-label={m.username+'每天工时'} disabled={!person||!days||automatic||!!person.dailyHours||settings?.workloadMode==='estimate'} type="number" min="0" max="24" step=".01" value={person?.dailyHours&&!automatic?'':days&&person?round(hours/days):0} placeholder={person?.dailyHours?'按天':undefined}
            onChange={e=>setHours(m.id,Number(e.target.value)*days)}/> 小时/天</label>
          <label><input aria-label={m.username+'总工时'} disabled={!person||automatic||!!person.dailyHours} type="number" min="0" max={settings||!days?100000:Math.min(100000,days*24)} step=".01" value={person?hours:0}
            onChange={e=>setHours(m.id,Number(e.target.value))}/> 时</label><small>{days?days+' 天':'未排期'}</small></div>
          {daily&&person&&!automatic&&<DailyAllocation task={target.task} person={member} hours={hours} values={person.dailyHours}
            change={(total,values)=>setHours(m.id,total,values)}/>}
        </Fragment>
      })}
      {!members.length&&<p>暂无项目成员</p>}
      {resources.length>0&&<fieldset><legend>虚拟资源 · 无账号，不发送通知</legend>{resources.filter(r=>r.name.toLowerCase().includes(search.toLowerCase())).map(r=>{
        const item=virtual.find(v=>v.id===r.id)
        const calculated=automatic && r.kind==='labor'
        const quantity=resourceQuantity(r,item?.quantity??1,target.task,settings)
        function change(quantity:number|null,dailyHours?:DailyHours){
          const rest=virtual.filter(v=>v.id!==r.id)
          setVirtualDraft(quantity===null?rest:[...rest,{id:r.id,quantity,dailyHours}])
        }
        return <Fragment key={r.id}><div className="allocation-person"><label><input type="checkbox" checked={!!item} disabled={!directory.data?.canManage} onChange={e=>change(e.target.checked?quantity:null)}/>{r.name}</label>
          <label><input type="number" aria-label={r.name+'分配数量'} min="0" step=".01" disabled={!directory.data?.canManage||!item||calculated||!!item.dailyHours} value={item?quantity:0} onChange={e=>change(Number(e.target.value))}/>{quantityUnit[r.kind]}</label></div>
          {daily&&directory.data?.canManage&&item&&r.kind==='labor'&&!calculated&&
            <DailyAllocation task={target.task} person={{name:r.name,hoursPerDay:r.capacity,workdays:r.workdays}}
              hours={quantity} values={item.dailyHours} change={change}/>}
        </Fragment>
      })}</fieldset>}
      {directory.error&&<p role="alert">{directory.error} <button type="button" onClick={directory.reload}>重新加载资源</button></p>}
      {directory.data?.canManage&&!!directory.data.catalog.length&&<p className="view-note">更多资源可先从「人员 → 虚拟资源」加入项目。</p>}
      {available&&<section className="picker-add-members">
        {available.length?<><strong>授予项目访问权限</strong>
          <AccessSelect value={access} onChange={setAccess} describe disabled={adding}/>
          <div className="resource-tools">{available.map(m=><button type="button" key={m.id} disabled={adding||busy} onClick={()=>addMember(m)}>{m.username}{m.viewer?'（只读）':''} · 加入项目</button>)}</div>
        </>:'全部团队成员均已加入项目'}
      </section>}
      {(message||error)&&<p role="alert">{message||error} <button type="button" onClick={()=>{onReload();directory.reload();setVirtualDraft(null)}}>重新加载</button></p>}
      <footer>{canAdd&&<button type="button" disabled={busy||adding} onClick={()=>available?setExtra(null):void loadExtra()}>{available?'取消添加':'＋ 从工作区添加'}</button>}
        <button type="submit" disabled={busy||adding}>好的</button></footer>
    </form>
  </div>,document.body)
}
