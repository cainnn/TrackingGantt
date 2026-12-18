'use client'

import {useEffect,useRef,useState} from 'react'
import {migrationLabels,policyLabels,type AccountRow,type MigrationDetails,type MigrationPreview,
  type Operation,type Policy,type Profile,type TransferRequest} from '@/lib/accountMigration'
import {postTeam,teamRequest} from '@/lib/client/teamRequest'
import {InviteLinks} from './TeamWorkspace/MemberControls'
import WorkspaceIcon from './WorkspaceIcon'
import './account-migration.css'

const endpoint='/api/users/migrations'
const format=(n:number)=>n.toLocaleString('zh-CN',{maximumFractionDigits:2})
const date=(v:string)=>new Date(v).toLocaleString('zh-CN',{hour12:false})
const blank={username:'',displayName:'',email:''}
const descriptions:Partial<Record<Operation,string>>={
  profile:'仅用于同一人修改登录资料。多人共用的账号请使用「移交项目」。',
  merge:'仅合并同一人的不同账号。原账号会永久停用，历史署名保留。多人共用时请移交项目。',
  disable:'停用会结束该账号的登录并释放席位，保留项目和历史记录。请先移交仍由它负责的项目。',
  enable:'按原有授权恢复账号。恢复后需重新登录，并占用一个席位。',
  tasks:'仅列出明确分配给此账号的未完成末级任务。不会移动已登记工时或按姓名匹配成员。',
}
type Props={source:AccountRow;users:AccountRow[];teamName:string;onClose:()=>void;onSaved:()=>Promise<void>}

function ProfileFields({value,change,personal}:{value:Profile;change:(v:Profile)=>void;personal:boolean}){
  return <div className="am-fields">
    <label>用户名<input required maxLength={50} autoComplete="off" value={value.username} placeholder="用于登录"
      onChange={e=>change({...value,username:e.target.value})}/></label>
    <label>姓名<input required={personal} maxLength={80} value={value.displayName??''} placeholder="成员姓名"
      onChange={e=>change({...value,displayName:e.target.value})}/></label>
    <label className="am-wide">个人邮箱<input required type="email" maxLength={254} autoComplete="off"
      value={value.email} placeholder="用于登录和接收邀请" onChange={e=>change({...value,email:e.target.value})}/></label>
  </div>
}

function Review({preview}:{preview:MigrationPreview}) {
  const {recipient,source}=preview
  return <>
    <h3>核对变更</h3>
    {recipient&&<div className="am-compare">{[source,recipient].map((user,i)=>
      <div key={i}><span>{i===0?'原账号':preview.operation==='profile'?'修改后':'接收人'}</span>
        <strong>{user.displayName||user.username}{user.displayName&&' · '+user.username}</strong><span>{user.email}</span>
      </div>)}<WorkspaceIcon name="right" size={18}/></div>}
    <p className="am-lead">{preview.summary}</p>
    {preview.effects.length>0&&<div className="am-effects">{preview.effects.map(p=>
      <div key={p.id}><strong>{p.name}</strong>
        <div>{p.ownership?'新所有者 · '+recipient?.username:
          ['tasks','merge'].includes(preview.operation)?'接收人 · '+p.targetRight:p.oldRight}</div>
        <p>转移 {p.moved} 项 · {format(p.hours)} 小时　保留原分配 {p.kept} 项　已登记 {format(p.loggedMinutes/60)} 小时</p>
      </div>)}</div>}
    <ul className="am-notes">{preview.notes.map(n=><li key={n}>{n}</li>)}</ul>
  </>
}

export default function AccountMigration({source,users,teamName,onClose,onSaved}:Props) {
  const dialog=useRef<HTMLDialogElement>(null),content=useRef<HTMLDivElement>(null)
  const [details,setDetails]=useState<MigrationDetails>()
  const [mode,setMode]=useState<Operation>('handoff')
  const [project,setProject]=useState('')
  const [target,setTarget]=useState('')
  const [profile,setProfile]=useState<Profile>(blank)
  const [policy,setPolicy]=useState<Policy>('keep')
  const [tasks,setTasks]=useState<string[]>([])
  const [query,setQuery]=useState('')
  const [preview,setPreview]=useState<MigrationPreview>()
  const [done,setDone]=useState(false)
  const [confirmation,setConfirmation]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [revision,setRevision]=useState(0)
  const item=details?.projects.find(p=>p.id===project)
  const owners=details?.projects.filter(p=>p.owner)??[]
  const handing=['handoff','invite','cancel'].includes(mode)
  const recent=item?.pending
  const profiles=users.filter(u=>u.id!==source.id&&u.team_role&&u.role!=='administrator'&&
    !u.pending&&!u.firstLogin&&!u.disabled&&!['viewer','owner'].includes(u.team_role))
  const options:Operation[]=source.mergedInto?[]:source.disabled?['enable']:
    ['handoff','tasks','profile','merge','disable']
  const available=handing?owners:details?.projects??[]
  const shownTasks=item?.transferable.filter(t=>t.name.toLowerCase().includes(query.trim().toLowerCase()))??[]
  const canSuspend=details?.teamCount===1&&!details.otherProjects&&!details.isOwner&&
    details.projects.length===1&&source.team_role!=='manager'
  function reset(){
    setTarget('');setQuery('');setTasks([]);setError('');setPolicy('keep')
    setPreview(undefined);setConfirmation('')
  }
  function select(operation:Operation,chosen?:string,data=details) {
    reset()
    const list=data?.projects??[]
    const selected=list.find(p=>p.id===chosen)??(operation==='tasks'?list.find(p=>p.transferable.length)??list[0]:list.find(p=>p.owner))
    setProject(selected?.id??'')
    setMode(operation)
    setProfile(operation==='profile'?{username:source.username,email:source.email,displayName:source.displayName}:
      operation==='invite'&&selected?.pending?{username:selected.pending.username,email:selected.pending.email,displayName:selected.pending.displayName}:blank)
    if(selected?.pending)setPolicy(selected.pending.policy)
  }
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])
  useEffect(()=>{
    let mounted=true
    setError('');setDetails(undefined)
    teamRequest<MigrationDetails>(endpoint+'?source='+source.id,{cache:'no-store'}).then(data=>{
      if(!mounted)return
      setDetails(data)
      const owner=data.projects.find(p=>p.owner)
      select(source.disabled?'enable':owner?'handoff':data.projects.some(p=>p.transferable.length)?'tasks':'profile',undefined,data)
    }).catch(e=>{if(mounted)setError(e.message)})
    return()=>{mounted=false}
  },[source.id,revision])
  function command():TransferRequest {
    return {source:source.id,operation:mode,
      ...((handing||mode==='tasks')&&{project}),
      ...((mode==='handoff'||mode==='tasks'||mode==='merge')&&{target}),
      ...((mode==='invite'||mode==='profile')&&{profile}),
      ...(handing&&{policy}),...(mode==='tasks'&&{taskIds:tasks})}
  }
  async function submit() {
    if(busy||done)return
    const applying=!!preview
    setBusy(true);setError('')
    try{
      const result=await postTeam<MigrationPreview>(endpoint,{action:applying?'apply':'preview',
        request:command(),...(applying&&{proof:preview.proof,confirmation})})
      setPreview(result)
      if(applying){setDone(true);await onSaved()}
      content.current?.scrollTo(0,0)
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  const noSelection=(handing&&!item?.owner)||(mode==='tasks'&&!tasks.length)
  const cannotSave=(mode==='disable'&&(!!owners.length||details?.isOwner||!!details?.otherProjects||details?.teamCount!==1))||
    (mode==='merge'&&(!!details?.isOwner||!!details?.otherProjects||details?.teamCount!==1))||
    (handing&&source.team_role==='owner')||(mode==='handoff'&&!!recent)
  const blocked=busy||!details||noSelection||cannotSave||(preview&&confirmation!==source.username)
  return <dialog className="account-migration" ref={dialog} aria-labelledby="am-title" onCancel={e=>{e.preventDefault();if(!busy)onClose()}}>
    <form onSubmit={e=>{e.preventDefault();void submit()}}>
      <header><div><h2 id="am-title">账号迁移</h2><span>{teamName}</span></div>
        <button type="button" aria-label="关闭账号迁移" disabled={busy} onClick={onClose}><WorkspaceIcon name="close" size={21}/></button>
      </header>
      <div className="am-body" ref={content}>
        {!details&&!error&&<p role="status">正在核对项目和任务…</p>}
        {done&&preview?<section className="am-result">
          <div><WorkspaceIcon name="check" size={26}/></div>
          <h3>{preview.receipt?'已生成接管邀请':'变更已保存'}</h3>
          <p>{preview.summary}</p>
          {preview.receipt&&<>
            <p>原账号仍可使用。接收人在 7 天内激活后，系统才会移交项目并{policyLabels[policy]}。</p>
            <InviteLinks links={preview.receipt.links} activation handoff mailReady={preview.receipt.mailReady} onClose={onClose}/>
          </>}
        </section>:preview?<><Review preview={preview}/>
          <label className="am-confirm">输入原用户名「{source.username}」确认本次操作
            <input required aria-label="确认原用户名" disabled={busy} autoComplete="off" value={confirmation}
              onChange={e=>setConfirmation(e.target.value)} placeholder={source.username}/></label>
        </>:details&&<>
          <section className="am-source">
            <div className="am-user"><b>{(source.displayName||source.username).slice(0,1).toUpperCase()}</b><div>
              <h3>{source.displayName||source.username}{source.displayName&&' · '+source.username}</h3>
              <span>{source.email}</span></div></div>
            <dl>{[
              ['关联项目',details.projects.length],['未完成任务',details.projects.reduce((n,p)=>n+p.transferable.length,0)],
              ['预计工时',format(details.projects.reduce((n,p)=>n+p.hours,0))+' 小时'],
            ].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          </section>
          {details.otherProjects>0&&<p className="am-warning">另有 {details.otherProjects} 个已归档或超出当前管理范围的项目，未纳入本次统计。</p>}
          {source.mergedInto?<p className="am-warning">此账号已合并并停用，仅保留历史。</p>:<>
          <fieldset disabled={busy}>
            <div className="am-modes" role="group" aria-label="选择迁移操作">
              {options.map(key=><button key={key} type="button" aria-pressed={key===mode||(key==='handoff'&&handing)}
                onClick={()=>select(key)}>{migrationLabels[key]}</button>)}
            </div>
            {descriptions[mode]&&<p className="am-hint">{descriptions[mode]}</p>}
            {(handing||mode==='tasks')&&(available.length?<label>选择项目
              <select value={project} onChange={e=>select(handing?'handoff':'tasks',e.target.value)}>
                {available.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
              </select></label>:<p className="am-hint">当前没有可{handing?'移交的自有项目':'转移的任务'}。</p>)}
            {item&&(handing||mode==='tasks')&&<p className="am-stats">{item.taskCount} 项任务 · 已关联本账号 {item.assigned} 项 · 已登记 {format(item.loggedMinutes/60)} 小时
              {item.unlinked>0&&<span>另有 {item.unlinked} 项仅填写了责任人姓名，保留原样。</span>}</p>}
            {handing&&item&&recent&&<section className="am-pending">
              <strong>{Date.parse(recent.expires)>Date.now()?'待接收人激活':'邀请已过期'} · {recent.username}</strong>
              <p>{recent.email} · {recent.sent?'邮件已提交':'尚未发送邮件'}</p>
              <p>{date(recent.expires)} 到期 · {policyLabels[recent.policy]}</p>
              <button type="button" onClick={()=>select('invite',project)}>重新生成邀请</button>
              <button type="button" onClick={()=>select('cancel',project)}>撤销交接</button>
            </section>}
            {handing&&item&&!recent&&<div className="am-choice" role="group" aria-label="接收人类型">
              <button type="button" aria-pressed={mode==='handoff'} onClick={()=>select('handoff',project)}>选择已有成员</button>
              <button type="button" aria-pressed={mode==='invite'} onClick={()=>select('invite',project)}>新建个人账号</button>
            </div>}
            {(mode==='handoff'&&item&&!recent||mode==='merge'||mode==='tasks'&&item)&&<label>接收人
              <select value={target} required onChange={e=>setTarget(e.target.value)}>
                <option value="">从当前工作区选择成员</option>
                {profiles.map(u=><option key={u.id} value={u.id}>{u.displayName?u.displayName+' · ':''}{u.username}　{u.email}</option>)}
              </select></label>}
            {mode==='invite'&&<p className="am-hint">激活后才移交项目。系统不会将共用账号的历史和任务归给接收人。</p>}
            {(mode==='profile'||mode==='invite'&&!recent)&&<ProfileFields value={profile} change={setProfile} personal={mode==='invite'}/>}
            {handing&&item&&mode!=='cancel'&&(!recent||mode==='invite')&&<label>接管后，原账号如何处理
              <select value={policy} onChange={e=>setPolicy(e.target.value as Policy)}>
                {Object.entries(policyLabels).map(([key,title])=><option key={key} value={key} disabled={key==='disable'&&!canSuspend}>{title}</option>)}
              </select></label>}
            {mode==='cancel'&&<p className="am-warning">撤销后，该链接不能用于接管。原账号仍可访问项目。</p>}
            {mode==='tasks'&&item&&<section className="am-tasks">
              <div><strong>未完成任务 · 已选 {tasks.length} / {item.transferable.length}</strong>
                <button type="button" onClick={()=>setTasks([...new Set([...tasks,...shownTasks.map(t=>t.id)])])}>全选当前结果</button>
                <button type="button" onClick={()=>setTasks([])}>清空</button></div>
              {item.transferable.length>0&&<input type="search" aria-label="搜索任务" value={query} placeholder="搜索任务名称" onChange={e=>setQuery(e.target.value)}/>}
              <div>{shownTasks.map(task=><label key={task.id}>
                <input type="checkbox" checked={tasks.includes(task.id)} onChange={e=>setTasks(e.target.checked?[...tasks,task.id]:tasks.filter(v=>v!==task.id))}/>
                <span>{task.name}</span><small>{format(task.hours)} 小时</small>
              </label>)}{!shownTasks.length&&<p className="am-hint">没有符合条件的任务。</p>}</div>
            </section>}
            {cannotSave&&!(mode==='handoff'&&recent)&&<p className="am-warning">请先核对工作区所有权、原账号拥有的项目和其他团队关联。</p>}
          </fieldset></>}
          {!!details.history.length&&<details className="am-history"><summary>最近的迁移记录 · {details.history.length}</summary>
            {details.history.map(h=><div key={h.id}><p>{h.summary}</p><small>{date(h.created)} · {h.actor}</small></div>)}</details>}
        </>}
      </div>
      {error&&<div role="alert" className="am-error">{error}<button type="button" disabled={busy} onClick={()=>{reset();setRevision(n=>n+1)}}>刷新数据</button></div>}
      <footer>
        {!done&&<button type="button" disabled={busy} onClick={()=>{if(!preview){onClose();return}setError('');setConfirmation('');setPreview(undefined)}}>{preview?'返回修改':'取消'}</button>}
        {done||source.mergedInto?<button type="button" className="am-primary" onClick={onClose}>完成</button>:
          <button type="submit" className="am-primary" disabled={!!blocked}>{busy?'正在核对…':!preview?'预览变更':
            mode==='invite'?'生成交接邀请':'确认'+migrationLabels[mode]}</button>}
      </footer>
    </form>
  </dialog>
}
