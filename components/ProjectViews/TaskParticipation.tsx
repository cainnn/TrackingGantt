'use client'
import { useBenefit } from '@/lib/client/useBenefit'
import {useEffect,useImperativeHandle,useMemo,useRef,useState,type Ref} from 'react'
import {buildTaskOutline} from '@/lib/taskOutline'
import type {PersonalActions, PersonalLocation} from '@/lib/personalTaskPlacement'
import type {Task,ProgressMode} from '@/types'
import {durationSettings,type ProjectSettings} from '@/lib/projectSettings'
import {durationValue} from '@/lib/workCalendar'
import AssignedDurationDialog from '../AssignedDurationDialog'
import PersonalTaskDialog from '../PersonalTaskDialog'
import {assignmentMessage} from '@/lib/personalTask'
import WorkspaceIcon from '../WorkspaceIcon'
import {acceptsStage,assignedNames,BOARD_STAGES,boardStage,leafTasks,workspaceProgress,type BoardStage,type WorkspaceData} from '@/lib/projectWorkspace'
import TaskDependencySummary from '../GanttChart/TaskDependencySummary'
import {PROJECT_RIGHTS,canCreatePersonalTask,explicitlyAssigned,mayParticipate,type ProjectRight} from '@/lib/projectRights'
import {getTodayYmd} from '@/lib/statusDatePolicy'
import {downloadWorkspaceFile,postTeam,teamRequest} from '@/lib/client/teamRequest'
import type {WorkspacePatch} from '@/lib/client/useWorkspace'
import {Conversation} from '../TeamWorkspace/Discussions'

export type ParticipationHandle=Omit<PersonalActions,'userId'>&{open:(id:string)=>void}
type Props={
  openRef:Ref<ParticipationHandle>
  gantt:boolean; revision?:string
  hourly:boolean; onLocate:(id:string)=>void; onPlanSaved:()=>void
  project:string; projectName:string; userId:string; right:ProjectRight; tasks:Task[]; selected?:string
  workspace:WorkspaceData; progressMode:ProgressMode; statusDate:string|null; settings?:ProjectSettings|null
  busy:boolean; error:string; onSave:(data:WorkspacePatch)=>Promise<boolean>; reload:()=>void
}
type Activity='message'|'time'|'file'
const labels={message:'评论',time:'工时',file:'附件'}
const notifyRead=()=>window.dispatchEvent(new Event('discussion-read'))

export default function TaskParticipation(props:Props) {
  const {project,userId,right,tasks,workspace,selected,busy}=props
  const [open,setOpen]=useState(false),[choice,setChoice]=useState('')
  const [mineOnly,setMineOnly]=useState(false)
  const [adjusting,setAdjusting]=useState(false)
  const [creating,setCreating]=useState<PersonalLocation|null>(null)
  const moving=useRef(false)
  const [created,setCreated]=useState('')
  const [notice,setNotice]=useState('')
  const config=durationSettings(props.settings,true)
  const canLog=useBenefit('time')
  const [tab,setTab]=useState<Activity>('message')
  const dialog=useRef<HTMLDialogElement>(null)
  const numbering=useMemo(()=>buildTaskOutline(tasks).numbers,[tasks])
  const options=useMemo(()=>leafTasks(tasks).map(task=>({
    task,assigned:explicitlyAssigned(workspace.taskMeta[task.id],userId),
  })),[tasks,userId,workspace])
  const mine=options.filter(t=>t.assigned)
  const canCreate=canCreatePersonalTask({project_right:right})
  useEffect(()=>{
    if (!created || !tasks.some(task=>task.id===created)) return
    setCreated('')
    props.onLocate(created)
  },[created,tasks,props.onLocate])
  const visible=mineOnly?mine:options
  const active=open?visible.find(t=>t.task.id===choice):options.find(t=>t.task.id===selected)??mine[0]??options[0]
  const canReport=!!active&&mayParticipate({project_right:right},'progress',active.assigned)
  const canDiscuss=!!active&&mayParticipate({project_right:right},'message',active.assigned)
  const visibleTab=canReport&&(canLog||tab!=='time')?tab:'message'
  const canAdjust=canReport&&props.progressMode==='auto'&&active?.task.start_date&&active.task.end_date&&
    !active.task.is_milestone&&!active.task.inactive
  const when=(value:string|null)=>value?.slice(0,props.hourly||value.slice(11,16)>'00:00'?16:10).replace('T',' ')||'待排期'
  const create:PersonalActions['create']=(id,where)=>{
    if(!canCreate||busy||moving.current)return
    const anchor=id?tasks.find(t=>t.id===id):null
    const parentId=where==='inside'?id:anchor?.parent_id
    const parent=parentId?tasks.find(t=>t.id===parentId):null
    if(id&&!anchor || parentId&&!parent) {setNotice('任务位置已变化，请刷新后再试。');return}
    const reference=(t:Task)=>({id:t.id,name:t.name,number:numbering.get(t.id)??''})
    setNotice('')
    setCreating({
      parent:parent?{...reference(parent),summary:tasks.some(t=>t.parent_id===parent.id)}:null,
      ...(anchor&&where!=='inside'?{anchor:reference(anchor),side:where}:{}),
      start:anchor?.start_date,
    })
  }
  const move:PersonalActions['move']=async move=>{
    if(!canCreate||busy||moving.current)return
    moving.current=true
    setNotice('正在保存任务位置…')
    try {
      const saved=await teamRequest<{count:number;number?:string}>('/api/projects/'+project+'/personal-tasks',{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({...move,revision:props.revision}),
      })
      setNotice(saved.count>1?'已移动 '+saved.count+' 项任务':saved.number?'任务已移至 '+saved.number:'位置未变化')
    } catch(error) {
      setNotice((error as Error).message)
    } finally {
      moving.current=false
      props.onPlanSaved()
    }
  }
  useImperativeHandle(props.openRef,()=>({open(id:string){show(false,id)},create,move}))
  function show(personal=false,id?:string) {
    const item=id?options.find(t=>t.task.id===id):personal&&!active?.assigned?mine[0]:active
    if(!item)return
    setMineOnly(personal);setNotice('');setAdjusting(false)
    setChoice(item.task.id)
    setTab('message');setOpen(true)
  }
  function savedDuration(){
    setAdjusting(false);setOpen(false);setNotice('已按实际工期更新计划')
    props.onPlanSaved()
  }
  useEffect(()=>{
    if(!open)return
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[open])
  return <section className="task-participation" aria-label="我的项目权限">
    <div><strong>{PROJECT_RIGHTS[right].label}</strong>
      {right==='commenter'?<span>可查看任务并评论</span>:mine.length?
        <button type="button" className="assigned-switch" disabled={busy} onClick={()=>show(true)} aria-haspopup="dialog">分配给我 {mine.length} 项</button>:
        <span>暂未分配任务</span>}
      {notice?<span role="status">{notice}</span>:<small>{canCreate&&props.gantt?'选中任务点「＋」新增，可拖动本人的任务行':right==='limited'?'可查看全部任务，新增时可指定或邀请责任人':right==='advanced'?'新增时可指定或邀请责任人，可评论全部任务':''}</small>}
    </div>
    {canCreate&&!props.gantt&&<button type="button" className="personal-task-add" aria-haspopup="dialog" disabled={busy}
      onClick={()=>create(selected??null,'after')}><WorkspaceIcon name="plus" size={15}/>新增任务</button>}
    <button type="button" className="join-task" onClick={()=>show()} disabled={!active||busy} aria-haspopup="dialog">
      {right==='commenter'?'任务评论':'任务协作'}
    </button>
    {canCreate&&creating&&<PersonalTaskDialog projects={[{id:project,name:props.projectName,project_settings:props.settings,
      time_granularity:props.hourly?'hour':'day',status_date:props.statusDate,progress_mode:props.progressMode}]}
      initialLocation={creating} onClose={()=>setCreating(null)} onCreated={task=>{
        setCreating(null);setCreated(task.id);setNotice('已新增任务'+assignmentMessage(task));props.onPlanSaved()
      }}/>}
    {open&&<dialog ref={dialog} className="task-participant-dialog" aria-labelledby="collaboration-heading" role="dialog"
      onCancel={e=>{e.preventDefault();if(!busy)setOpen(false)}}>
      <header><h2 id="collaboration-heading">{right==='commenter'?'任务评论':active&&!canDiscuss?'任务详情 · 只读':'任务协作'}</h2>
        <button type="button" aria-label="关闭任务协作" disabled={busy} onClick={()=>setOpen(false)}>×</button>
      </header>
      {!active?<p>当前没有可参与的任务。</p>:<>
        <div className="assignment-tools">
          <strong>{mineOnly?'分配给我 · '+mine.length:'任务'}</strong>
          <button className="locate-assignment" type="button" disabled={busy}
            onClick={()=>{setOpen(false);props.onLocate(active.task.id)}}>在甘特图中定位</button>
        </div>
        <label className="choose-task"><span className="sr-only">任务</span>
          <select value={active.task.id} disabled={busy} onChange={e=>{setChoice(e.target.value);setTab('message');setAdjusting(false)}}>
            {visible.map(({task,assigned})=><option key={task.id} value={task.id}>
              {numbering.get(task.id)?numbering.get(task.id)+' · ':''}{task.name}{assigned?'（分配给我）':''}
            </option>)}
          </select>
        </label>
        <div className="assignment-dates">
          <span>开始 {when(active.task.start_date)}</span>
          <span>结束 {when(active.task.end_date)}</span>
          {!canAdjust&&active.task.duration!=null&&<span>持续时间 {durationValue(active.task,config)} 小时</span>}
        </div>
        {!canReport&&<div className="assignment-summary">
          <strong>完成 {workspaceProgress(active.task,workspace.taskMeta,props.statusDate,props.progressMode,props.settings)}%</strong>
          <span>负责人　{assignedNames(active.task,workspace.taskMeta[active.task.id]).join('、')||'未分配'}</span>
          {active.task.note&&<p className="whitespace-pre-wrap">{active.task.note}</p>}
        </div>}
        <TaskDependencySummary key={active.task.id} id={active.task.id} onClose={()=>setOpen(false)}/>
        {canAdjust&&<section className="assignment-duration" aria-label="计划与实施工期">
          <div>计划与实施工期<strong>{durationValue(active.task,config)||'—'} 小时</strong></div>
          <button type="button" disabled={busy} className="duration-open" onClick={()=>setAdjusting(true)}>校正计划工期</button>
        </section>}
        {canReport&&<ProgressEditor key={'progress:'+active.task.id} {...props} task={active.task}/>}
        {!canReport&&right==='advanced'&&<p className="directory-note">该任务由其他成员负责，你可以在这里评论。</p>}
        {!canDiscuss?<p className="directory-note">此任务未分配给你。你可以查看排期和进度，在本人任务上参与协作。</p>:<>
        <div className="collaboration-tabs" aria-label="任务记录">
          {(Object.keys(labels) as Activity[]).filter(k=>k==='message'||(canReport&&(canLog||k!=='time'))).map(k=>
            <button key={k} type="button" aria-pressed={visibleTab===k} onClick={()=>setTab(k)}>{labels[k]}</button>)}
        </div>
        {visibleTab==='message'?<Conversation inline key={'comments:'+active.task.id} thread={{project_id:project,project_name:props.projectName,
          task_id:active.task.id,name:active.task.name,parent_name:null}} userId={userId} readOnly={false} onChange={notifyRead}/>:
          <TaskEntries key={visibleTab+active.task.id} project={project} task={active.task.id} kind={visibleTab}/>}
        </>}
      </>}
    </dialog>}
    {open&&canAdjust&&active&&adjusting&&<AssignedDurationDialog key={active.task.id} projectName={props.projectName}
      task={active.task} statusDate={props.statusDate} settings={props.settings} hourly={props.hourly}
      onClose={()=>setAdjusting(false)} onSaved={savedDuration}/>}
  </section>
}

function ProgressEditor({task,workspace,progressMode,statusDate,settings,busy,error,onSave,reload}:Props&{task:Task}) {
  const manual=progressMode==='manual'
  const value=workspaceProgress(task,workspace.taskMeta,statusDate,progressMode,settings)
  const current=boardStage(task,workspace.taskMeta,statusDate,progressMode,settings)
  const [percent,setPercent]=useState(String(value)),[stage,setStage]=useState<BoardStage>(current)
  const [saved,setSaved]=useState(false)
  const pending=!manual&&!!workspace.taskMeta[task.id]?.waitingFor?.length
  useEffect(()=>{setPercent(String(value));setStage(current)},[value,current])
  const valid=!!percent&&Number.isInteger(Number(percent))&&Number(percent)>=0&&Number(percent)<=100
  const changed=manual?valid&&Number(percent)!==value:stage!==current
  async function submit(){
    if(!changed||busy)return
    const amount=Number(percent)
    const target=manual?(amount===0?'open':amount===100?'done':'in_progress'):stage
    setSaved(await onSave({action:'task',taskId:task.id,patch:{stage:target},...(manual&&{reportPercent:amount})}))
  }
  return <form className="progress-entry" onSubmit={e=>{e.preventDefault();void submit()}}>
    <div className="progress-entry-title">
      <strong>任务进度</strong><span>{BOARD_STAGES[current]} · {value}%</span>
    </div>
    <progress max={100} value={value} aria-label="已完成比例"/>
    {manual?<label>完成比例（%）<input type="number" required min="0" max="100" step="1" value={percent}
      disabled={busy} onChange={e=>{setPercent(e.target.value);setSaved(false)}}/></label>:
      <label>任务状态<select value={stage} disabled={busy||pending} onChange={e=>{setStage(e.target.value as BoardStage);setSaved(false)}}>
        {(Object.keys(BOARD_STAGES) as BoardStage[]).map(key=><option key={key} disabled={!acceptsStage(task,key,statusDate,progressMode)} value={key}>{BOARD_STAGES[key]}</option>)}
      </select></label>}
    <button type="submit" className="join-task" disabled={busy||!changed||pending}>{busy?'正在保存…':manual?'保存进度':'保存状态'}</button>
    {!manual&&<small>{pending?'前置任务尚未完成。':'项目按状态日期自动计算比例，可以调整当前可用的流程状态。'}</small>}
    {saved&&<p role="status">已保存</p>}
    {error&&<p role="alert">{error}<button type="button" onClick={reload}>重新加载</button></p>}
  </form>
}

interface Entry {id:string;entry_date:string;note:string;minutes:number;file_name:string;username:string;bytes:number}
function TaskEntries({project,task,kind}:{project:string;task:string;kind:'file'|'time'}) {
  const [entries,setEntries]=useState<Entry[]>([]),[refresh,setRefresh]=useState(0),[page,setPage]=useState(0)
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
  const endpoint='/api/workspace/activity'
  useEffect(()=>{
    let current=true
    const params=new URLSearchParams({project,task,kind,offset:String(page*50)})
    teamRequest<Entry[]>(endpoint+'?'+params).then(rows=>{if(current)setEntries(rows)}).catch(e=>{if(current)setError(e.message)})
    return ()=>{current=false}
  },[project,task,kind,page,refresh])
  async function add(form:HTMLFormElement){
    if(busy)return
    const data=new FormData(form)
    setError('');setMessage('');setBusy(true)
    try {
      if(kind==='time') {
        await postTeam(endpoint,{kind,task,project,date:data.get('date'),minutes:Number(data.get('minutes')),note:data.get('note')})
      }else{
        const file=data.get('attachment')
        if(!(file instanceof File)||!file.name||file.size>5*1024*1024)throw new Error('请选择不超过 5 MB 的附件')
        await teamRequest(endpoint+'?'+new URLSearchParams({project,task,upload:'1',name:file.name}),{method:'POST',body:file})
      }
      form.reset();setPage(0);setRefresh(n=>n+1);setMessage(kind==='time'?'工时已记录':'附件已上传')
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <section className="participant-activity">
    <form onSubmit={e=>{e.preventDefault();void add(e.currentTarget)}}>
      {kind==='time'?<>
        <div><label>工作日期<input type="date" required name="date" defaultValue={getTodayYmd()}/></label>
          <label>时长（分钟）<input name="minutes" type="number" required step="1" min="1" max="1440" defaultValue="60"/></label></div>
        <label>工作说明<textarea name="note" rows={2} maxLength={2000}/></label>
      </>:<label>选择附件（最多 5 MB）<input name="attachment" required type="file"/></label>}
      <button type="submit" className="join-task" disabled={busy}>{kind==='time'?'记录工时':'上传附件'}</button>
    </form>
    {message&&<p role="status">{message}</p>}
    {error&&<p role="alert">{error}</p>}
    <ul>{entries.slice(0,50).map(row=><li key={row.id}>{kind==='time'?<>
      <strong>{row.entry_date?.slice(0,10)} · {row.minutes} 分钟</strong><p>{row.note}</p>
    </>:<><button type="button" onClick={()=>downloadWorkspaceFile(row).catch(e=>setError(e.message))}>{row.file_name}</button>
      <small>{row.username} · {Math.ceil(row.bytes/1024)} KB</small></>}</li>)}</ul>
    {!!page&&<button type="button" onClick={()=>setPage(n=>n-1)}>上一页</button>}
    {entries.length>50&&<button type="button" onClick={()=>setPage(n=>n+1)}>下一页</button>}
  </section>
}
