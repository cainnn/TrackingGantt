'use client'
import { useBenefit } from '@/lib/client/useBenefit'
import {Fragment,useEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import type {Task} from '@/types'
import {taskDays,workingDays,type TaskMeta} from '@/lib/projectWorkspace'
import {enrollmentOptions,type ProjectCandidate} from '@/lib/client/teamRequest'
import {useResourceDirectory} from '@/lib/client/useResourceDirectory'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import { allocationCalendar, capacityInSpan } from '@/lib/effort'
import { resourceQuantity } from '@/lib/projectBudget'
import { workdayCount } from '@/lib/workCalendar'
import { WORKLOAD_MODES } from '@/lib/projectSettings'
import {InviteLinks,sendActivation,type Delivery} from '../TeamWorkspace/MemberControls'
import {EnrollMember,EnrollmentNotice} from '../TeamWorkspace/EnrollMember'
import type {AssignedEnrollment,EnrollmentResult} from '@/lib/projectEnrollment'
import type {WorkspacePatch} from '@/lib/client/useWorkspace'
import {quantityUnit} from '@/lib/teamWorkspace'
import {standardAvailability,type LoadMember,type DailyHours} from '@/lib/workloadCalendar'
import DailyAllocation from './DailyAllocation'
type VirtualSelection={id:string;quantity:number;dailyHours?:DailyHours}
type Selection=Omit<Extract<WorkspacePatch,{action:'people'}>,'action'|'taskId'>
export type Member=LoadMember & {role:string;pending?:boolean}
export type AllocationTarget={task:Task;left:number;bottom:number}
type Pending={userId:string;hours:number;dailyHours?:DailyHours}
const round=(hours:number)=>Math.round(hours*100)/100
export default function PeopleAllocationPicker({target,meta,members,canAdd,project,busy:workspaceBusy,error,onSave,onReload,onClose}:{
  target:AllocationTarget;meta?:TaskMeta;members:Member[];canAdd:boolean;project:string;busy:boolean;error:string
  onSave:(selection:Selection,onEnrolled?:(result:EnrollmentResult)=>void)=>Promise<boolean>;onReload:()=>void;onClose:()=>void
}){
  const { settings, workspace } = useScheduleOptions()
  const daily=useBenefit('workload')
  const automatic = settings?.workloadMode === 'duration'
  const legacyName=!meta?.people?target.task.assignee?.trim():undefined
  const [retainLegacy,setRetainLegacy]=useState(true)
  const [selected,setSelected]=useState<Pending[]>(()=>meta?.people??[])
  const [search,setSearch]=useState(''),[extra,setExtra]=useState<ProjectCandidate[]|null>(null),[message,setMessage]=useState('')
  const [expanded,setExpanded]=useState(false)
  const [enrolling,setEnrolling]=useState<ProjectCandidate|'new'|null>(null)
  const [receipt,setReceipt]=useState<(EnrollmentResult&{delivery?:Delivery})|null>(null)
  const [mailReady,setMailReady]=useState(false),[sending,setSending]=useState(false)
  const busy=workspaceBusy||sending
  const query=search.trim().toLowerCase()
  const showWorkspace=canAdd&&(expanded||!!query)
  const needOptions=showWorkspace||(canAdd&&enrolling==='new')
  useEffect(()=>{
    if(!needOptions||extra)return
    let current=true
    enrollmentOptions(project).then(result=>{if(current){setExtra(result.members);setMailReady(result.mailReady);setMessage('')}})
      .catch(e=>{if(current)setMessage(e.message)})
    return()=>{current=false}
  },[needOptions,project,extra])
  const directory=useResourceDirectory(project,true)
  const [virtualDraft,setVirtualDraft]=useState<VirtualSelection[]|null>(null)
  const virtual=virtualDraft??directory.data?.assignments.filter(a=>a.task_id===target.task.id).map(a=>({id:a.resource_id,quantity:a.quantity,dailyHours:a.dailyHours??undefined}))??[]
  const resources=directory.data?.resources??[]
  const dialog=useRef<HTMLDivElement>(null)
  const span=taskDays(target.task)
  const manual=(values?:DailyHours)=>daily&&!automatic&&values&&Object.values(values).some(v=>v!==0)?values:undefined
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.key!=='Escape')return
      e.stopPropagation()
      if(busy)return
      if(enrolling)setEnrolling(null)
      else onClose()
    }
    // A click outside must not lose a newly issued activation link.
    const outside=(e:MouseEvent)=>{
      if(!busy&&!enrolling&&!receipt?.links.length&&!dialog.current?.contains(e.target as Node))onClose()
    }
    document.addEventListener('keydown',key,true);document.addEventListener('mousedown',outside)
    return()=>{document.removeEventListener('keydown',key,true);document.removeEventListener('mousedown',outside)}
  },[onClose,busy,enrolling,receipt])
  useEffect(()=>{if(dialog.current)dialog.current.scrollTop=0},[enrolling,receipt])
  function setHours(id:string,value:number,dailyHours?:DailyHours){
    const next={userId:id,hours:round(value),dailyHours}
    setSelected(prev=>prev.some(p=>p.userId===id)?prev.map(p=>p.userId===id?next:p):[...prev,next])
  }
  async function saveSelection(enrollment?:AssignedEnrollment,sendMail=false){
    const people=selected.filter(p=>members.some(m=>m.id===p.userId))
      .map(({userId,hours,dailyHours})=>({userId,hours,dailyHours:manual(dailyHours)}))
    const virtual=virtualDraft?.map(a=>({...a,dailyHours:manual(a.dailyHours)}))
    const keepLegacyName=retainLegacy&&!people.length&&!enrollment?legacyName:undefined
    if(keepLegacyName&&!virtual){onClose();return}
    let result:EnrollmentResult|undefined
    const saved=await onSave({people,virtual,resourceRevision:directory.data?.revision,keepLegacyName,enrollment},r=>{result=r})
    if(!saved)return
    if(!result||!enrollment){onClose();return}
    const userId=result.member.id
    setSelected(people.some(p=>p.userId===userId)?people:[...people,{userId,hours:enrollment.hours}])
    if(virtual){setVirtualDraft(null);directory.reload()}
    if(sendMail)setSending(true)
    const delivery=sendMail?await sendActivation(result):undefined
    setSending(false)
    setReceipt({...result,delivery});setEnrolling(null);setSearch('');setExpanded(false);setExtra(null);setMessage('')
  }
  const match=(m:{username:string;displayName?:string|null})=>[m.username,m.displayName].some(v=>v?.toLowerCase().includes(query))
  const filtered=members.filter(match)
  const available=extra?.filter(m=>!members.some(old=>old.id===m.id)&&match(m))
  const candidate=enrolling&&enrolling!=='new'?enrolling:undefined
  const knownResource=workspace?.resources.find(r=>r.name===candidate?.username)
  const capacity=settings?capacityInSpan(target.task,settings,knownResource??{name:candidate?.username||'新成员',...standardAvailability})
    :span&&!target.task.is_milestone?workingDays(span.start,span.end)*standardAvailability.hoursPerDay:0
  const suggested=automatic?capacity:!selected.length?meta?.effortHours??capacity:0
  const enrollmentTask={automatic,hours:round(Math.min(100000,Math.max(0,suggested)))}
  const [windowSize,resize]=useState(()=>({width:window.innerWidth,height:window.innerHeight}))
  useEffect(()=>{
    const resized=()=>resize({width:window.innerWidth,height:window.innerHeight})
    window.addEventListener('resize',resized)
    return()=>window.removeEventListener('resize',resized)
  },[])
  const top=Math.max(8,Math.min(target.bottom+2,windowSize.height-610))
  return createPortal(<div ref={dialog} className="allocation-picker" role="dialog" aria-label={'分配人员 · '+target.task.name}
    style={{top,left:Math.max(8,Math.min(target.left,windowSize.width-570)),maxHeight:windowSize.height-top-8}}>
    <div className="view-heading"><strong>人员 · {target.task.name}</strong><button aria-label="关闭分配面板" disabled={busy} onClick={onClose}>×</button></div>
    {receipt?<section className="allocation-receipt">
      <EnrollmentNotice result={receipt} assigned/>
      {!!receipt.links.length&&<InviteLinks links={receipt.links} activation mailReady={receipt.mailReady} initialDelivery={receipt.delivery}
        onClose={()=>setReceipt({...receipt,links:[]})}/>}
      {error&&<p role="alert">{error}</p>}
      <footer><button type="button" onClick={()=>setReceipt(null)}>继续分配</button>
        <button type="button" className="allocation-done" onClick={onClose}>完成</button></footer>
    </section>:enrolling&&canAdd?<EnrollMember task={enrollmentTask} initial={search.trim()||legacyName} candidate={candidate}
      busy={busy} error={error} mailReady={mailReady} sending={sending} onCancel={()=>setEnrolling(null)}
      onEnroll={(input,hours,sendMail)=>void saveSelection({...input,hours},sendMail)}/>:<>
    <div className="allocation-search">
      <input type="search" aria-label="搜索项目成员" placeholder={canAdd?'搜索项目或工作区成员':'搜索项目成员'} value={search} onChange={e=>setSearch(e.target.value)}/>
      {canAdd&&<button type="button" disabled={busy} onClick={()=>setEnrolling('new')}>＋ 新建成员</button>}
    </div>
    <form onSubmit={e=>{e.preventDefault();void saveSelection()}}>
      {settings && <p className="view-note">{WORKLOAD_MODES[settings.workloadMode]} · {automatic ? '按工作时段与每日容量计算工时' :
        settings.workloadMode === 'estimate' ? '分配即时保存，排期变化加入计划草稿' : '可按总工时自动分摊，也可按天分配'}</p>}
      {legacyName&&<div className="allocation-legacy">
        <label><input type="checkbox" aria-label="保留历史责任人" checked={retainLegacy&&!selected.length} disabled={!!selected.length}
          onChange={e=>setRetainLegacy(e.target.checked)}/> 保留历史责任人「{legacyName}」</label>
        <small>{selected.length?'保存后由所选成员接手。':'此姓名尚未关联账号。选择成员后由对应账号接手。'}</small>
      </div>}
      <p className="allocation-heading">项目成员 · 分配任务保留原有权限</p>
      {filtered.map(m=>{
        const person=selected.find(p=>p.userId===m.id)
        const member=workspace?.resources.find(r=>r.name===m.username) ?? { name:m.username,...(m.calendar??standardAvailability) }
        const days=span && settings ? workdayCount(allocationCalendar(settings,member),span.start,span.end+1) : span?(workingDays(span.start,span.end,member.workdays)||span.end-span.start+1):0
        const hours=automatic ? round(capacityInSpan(target.task,settings,member)) : person?.hours ?? 0
        return <Fragment key={m.id}><div className="allocation-person"><label><input type="checkbox" checked={!!person} onChange={e=>e.target.checked?setHours(m.id,automatic?Math.min(100000,hours):legacyName&&!selected.length?meta?.effortHours??0:0):setSelected(prev=>prev.filter(p=>p.userId!==m.id))}/>
          <i>{(m.displayName||m.username).slice(0,1).toUpperCase()}</i><span title={m.username}>{m.displayName&&m.displayName+' · '}{m.username}{m.pending&&<small className="enroll-badge">待激活</small>}</span></label>
          <label><input aria-label={m.username+'每天工时'} disabled={!person||!days||automatic||!!person.dailyHours||settings?.workloadMode==='estimate'} type="number" min="0" max="24" step=".01" value={person?.dailyHours&&!automatic?'':days&&person?round(hours/days):0} placeholder={person?.dailyHours?'按天':undefined}
            onChange={e=>setHours(m.id,Number(e.target.value)*days)}/> 小时/天</label>
          <label><input aria-label={m.username+'总工时'} disabled={!person||automatic||!!person.dailyHours} type="number" min="0" max={settings||!days?100000:Math.min(100000,days*24)} step=".01" value={person?hours:0}
            onChange={e=>setHours(m.id,Number(e.target.value))}/> 时</label><small>{days?days+' 天':'未排期'}</small></div>
          {daily&&person&&!automatic&&<DailyAllocation task={target.task} person={member} hours={hours} values={person.dailyHours}
            change={(total,values)=>setHours(m.id,total,values)}/>}
        </Fragment>
      })}
      {!filtered.length&&<p className="allocation-empty">{query?'项目中没有匹配的成员':'暂无项目成员'}</p>}
      {showWorkspace&&<section className="picker-add-members">
        <strong>工作区成员</strong>
        {!available&&!message&&<span role="status">正在搜索工作区…</span>}
        {available?.map(m=><button type="button" key={m.id} disabled={busy} onClick={()=>setEnrolling(m)}>
          <span>{m.displayName&&m.displayName+' · '}{m.username}{m.pending&&<small className="enroll-badge">待激活</small>}{m.viewer?'（只读）':''}</span>
          <span>加入并分配</span>
        </button>)}
        {available?.length===0&&(query&&!filtered.length?
          <button type="button" className="allocation-create-match" disabled={busy} onClick={()=>setEnrolling('new')}>＋ 新建成员「{search.trim()}」</button>:
          <span>{query?'没有其他匹配的工作区成员':'全部工作区成员均已加入项目'}</span>)}
      </section>}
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
      {(message||error)&&<p role="alert">{message||error} <button type="button" onClick={()=>{onReload();directory.reload();setVirtualDraft(null)}}>重新加载</button></p>}
      <footer>{canAdd&&!query&&<button type="button" disabled={busy} onClick={()=>setExpanded(!expanded)}>{expanded?'收起工作区成员':'＋ 从工作区添加'}</button>}
        <button type="submit" disabled={busy}>好的</button></footer>
    </form></>}
  </div>,document.body)
}
