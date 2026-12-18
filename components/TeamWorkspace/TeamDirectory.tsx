'use client'
import { useBenefit } from '@/lib/client/useBenefit'
import {useEffect,useState,type FormEvent} from 'react'
import {postTeam,teamRequest,projectCandidates,type ProjectCandidate} from '@/lib/client/teamRequest'
import {isPlan} from '@/lib/subscription'
import {useAppSelector} from '@/store/hooks'
import {RESOURCE_KINDS,costUnit,type VirtualResource,type ResourceKind} from '@/lib/teamWorkspace'

import type {EnrollmentResult} from '@/lib/projectEnrollment'
import {EnrollMember,EnrollmentNotice} from './EnrollMember'
import AssignedRegistration from './AssignedRegistration'
import ProjectViewerDialog from './ProjectViewerDialog'
import WorkspaceIcon from '../WorkspaceIcon'
import ResourceLoadLink from './ResourceLoadLink'
import MemberCalendar from './MemberCalendar'
import TeamMailSettings from './TeamMailSettings'
import {AccessSelect,InviteLinks,sendActivation,type Delivery,grantOptions,memberMode,rightDescription,rightTitle,type DirectoryMember,type InviteLink} from './MemberControls'
const roles:Record<string,string>={owner:'团队所有者',manager:'团队管理员',member:'团队成员',viewer:'只读成员'}
type Invitation={id:string;activation_user_id?:string|null;email:string;account_role:string;access_mode:string;project_name:string|null;project_right?:string|null;status:string;expires_at:string;sent_at?:string;conversion_name?:string}
interface Directory {mailReady:boolean;manage:boolean;members:DirectoryMember[];invites:Invitation[];resources:VirtualResource[];seats:{active:number;reserved:number;seat_limit:number|null}|null}
export default function TeamDirectory({project,onChanged,readOnly=false}:{project?:string;onChanged?:()=>void;readOnly?:boolean}){
  const user=useAppSelector(s=>s.auth.user)
  const projectName=useAppSelector(s=>s.project.currentProject?.id===project?s.project.currentProject?.name:null)
  const [viewerOpen,setViewerOpen]=useState(false)
  const [data,setData]=useState<Directory|null>(null),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [tab,setTab]=useState('members'),[action,setAction]=useState(''),[search,setSearch]=useState(''),[access,setAccess]=useState('limited'),[role,setRole]=useState('member'),[emails,setEmails]=useState('')
  const [receipt,setReceipt]=useState<(EnrollmentResult&{delivery?:Delivery})|null>(null)
  const [sending,setSending]=useState(false)
  const [activation,setActivation]=useState(false)
  const [links,setLinks]=useState<InviteLink[]>([])
  const [candidates,setCandidates]=useState<ProjectCandidate[]|null>(null)
  useEffect(()=>{
    if(action!=='grant'||!project)return
    let current=true
    setCandidates(null)
    projectCandidates(project).then(rows=>{if(current)setCandidates(rows)}).catch(e=>{if(current){setAction('');setError(e.message)}})
    return()=>{current=false}
  },[action,project])
  const [selected,setSelected]=useState<string[]>([]),[editing,setEditing]=useState<VirtualResource|null>(null)
  useEffect(()=>{let current=true
    teamRequest<Directory>('/api/team-directory'+(project?'?project='+project:'')).then(d=>{if(current)setData(d)}).catch(e=>{if(current)setError(e.message)})
    return()=>{current=false}
  },[project,user?.teamId,revision])
  async function save(values:Record<string,unknown>,sendMail=false){
    if(busy)return false
    setError('');setBusy(true)
    try{
      const result=await postTeam<{links?:InviteLink[]}>('/api/team-directory',{...values,project})
      const enrolled=values.action==='enroll'?result as EnrollmentResult:null
      if(sendMail&&enrolled)setSending(true)
      const delivery=sendMail&&enrolled?await sendActivation(enrolled):undefined
      setReceipt(enrolled?{...enrolled,delivery}:null)
      setActivation(!!enrolled||values.action==='activationLink'||!!data?.invites.find(i=>i.id===values.invite)?.activation_user_id)
      setLinks(result?.links??[]);setRevision(n=>n+1);onChanged?.()
      setAction('');setEditing(null);setEmails('');setSelected([])
      if(enrolled)setSearch('')
      return true
    }
    catch(e){setError((e as Error).message);return false}finally{setBusy(false);setSending(false)}
  }
  const manage=data?.manage&&!readOnly
  const members=data?.members.filter(m=>[m.username,m.displayName,m.email].some(value=>value?.toLowerCase().includes(search.toLowerCase())))
  const budgets=useBenefit('budget'),personal=useBenefit('personalCalendar')
  const seats=data?.seats
  function open(mode:string){if(busy)return;setReceipt(null);setAction(mode);setError('');setSelected([]);setEditing(null);setLinks([]);setAccess('limited');setRole('member')}
  return <section className="team-panel member-directory">
    <div className="view-heading"><h2>{project?'项目成员':'团队与资源'}</h2>
    {project&&manage&&<button type="button" disabled={busy} className="pv-entry" onClick={()=>setViewerOpen(true)}>
      <WorkspaceIcon name="eye" size={16}/>项目查看账号</button>}
    {project&&manage&&viewerOpen&&<ProjectViewerDialog key={project} project={project}
      projectName={projectName||'当前项目'} onClose={()=>setViewerOpen(false)}/>}
    {!project&&<div className="resource-tabs">{[['members','团队成员'],['resources','虚拟资源']].map(([key,title])=><button key={key} aria-pressed={tab===key} onClick={()=>{setTab(key);open('');setSearch('')}}>{title}</button>)}</div>}</div>
    {error&&<p role="alert">{error}</p>}
    {!data?(!error&&<p>正在读取团队目录…</p>):<>
    <p className="directory-note">{tab==='resources'?'虚拟资源只用于排期、工作负载与成本，无登录账号，不占席位。转换为真实用户请进入对应项目的「人员 → 虚拟资源」。':
      project?manage?'从已有任务批量注册成员，或通过邮箱邀请。新成员可直接登录并在「账户设置」修改密码，已有成员保留原项目权限。':'以下成员参与本项目。':
      '工作区所有者可查看本工作区的全部项目。团队管理员和成员只看到自己加入的项目，任务分配不会自动授予项目权限。'}</p>
    {!project&&seats&&<div className="seat-summary"><span>已激活 <strong>{seats.active}</strong></span><span title="待激活账号和待接受邀请按邮箱合并预留席位">邀请预留 <strong>{seats.reserved}</strong></span><span>可用席位 <strong>{seats.seat_limit===null?'不限':seats.seat_limit-seats.active-seats.reserved}</strong></span>{user?.role==='administrator'&&(isPlan(user.subscription?.plan)?<a href="/dashboard?view=subscription">调整套餐席位</a>:<button onClick={()=>open('seats')}>设置席位</button>)}{user?.role==='administrator'&&<button onClick={()=>open(action==='mail'?'':'mail')}>发件邮箱设置</button>}</div>}
    <div className="directory-tools"><input type="search" placeholder={tab==='resources'?'搜索虚拟资源':'搜索成员'} aria-label="搜索团队目录" value={search} onChange={e=>setSearch(e.target.value)}/>
      {manage&&tab==='members'&&<>{project&&<><button onClick={()=>open('grant')}>从工作区添加</button>
          <button onClick={()=>open('assigned')}>从任务注册</button>
          <button className="primary-action" onClick={()=>open('enroll')}>＋ 新建成员</button></>}
          <button className={project?'':'primary-action'} onClick={()=>open('invite')}>邀请成员</button></>}
      {manage&&tab==='resources'&&<button onClick={()=>open('resource')}>＋ 创建虚拟资源</button>}</div>
    {action==='mail'&&manage&&!project&&user?.role==='administrator'&&<TeamMailSettings key={user.teamId} onSaved={()=>setRevision(n=>n+1)} onClose={()=>open('')}/>}
    {action==='assigned'&&project&&manage&&<AssignedRegistration project={project} onClose={()=>open('')}
      onChanged={()=>{setSearch('');setRevision(n=>n+1);onChanged?.()}}/>}
    {action&&action!=='mail'&&action!=='assigned'&&manage&&<div className="team-editor"><button className="editor-close" onClick={()=>open('')} aria-label="关闭编辑">×</button>
      {action==='enroll'&&project&&<EnrollMember initial={search} busy={busy} sending={sending} mailReady={data.mailReady}
        onCancel={()=>open('')} onEnroll={(enrollment,_,sendMail)=>void save({action,enrollment},sendMail)}/>}
      {action==='seats'&&<form onSubmit={e=>{e.preventDefault();const n=new FormData(e.currentTarget).get('limit');void save({action,limit:n?Number(n):null})}}><label>团队席位上限（留空为不限）<input name="limit" type="number" min={1} defaultValue={seats?.seat_limit??''}/></label><button disabled={busy}>保存席位</button></form>}
      {action==='grant'&&<form className="member-form" onSubmit={e=>{e.preventDefault();void save({action,members:selected,...grantOptions(access)})}}>
        <h3>从工作区选择项目成员</h3>
        <div className="member-choices">{candidates?.map(m=><label key={m.id}>
          <input type="checkbox" disabled={m.viewer&&access!=='view'} checked={selected.includes(m.id)} onChange={e=>setSelected(e.target.checked?[...selected,m.id]:selected.filter(v=>v!==m.id))}/>{m.displayName&&m.displayName+' · '}{m.username}{m.pending&&<small className="enroll-badge">待激活</small>}{m.workspaceOwner?'（工作区所有者，加入后可分配任务）':m.viewer?'（仅允许只读）':''}
        </label>)}{!candidates&&<p>正在读取可添加成员…</p>}{candidates?.length===0&&<p>当前工作区的成员均已加入此项目</p>}</div>
        {candidates?.some(m=>m.workspaceOwner&&selected.includes(m.id))&&
          <p className="directory-note">工作区所有者始终可查看和编辑本工作区的全部项目。下方权限仅对其他成员生效。</p>}
        <div>项目权限<AccessSelect managerOption describe value={access} onChange={v=>{setAccess(v);if(v!=='view')setSelected(prev=>prev.filter(id=>!candidates?.find(m=>m.id===id)?.viewer))}}/></div>
        <button type="submit" disabled={busy||!selected.length}>加入项目</button>
      </form>}
      {action==='invite'&&<form className="member-form" onSubmit={e=>{e.preventDefault();void save({action,emails,role,access})}}>
        <h3>{project?'邀请新成员加入项目':'邀请新成员加入工作区'}</h3>
        <label>受邀人邮箱<textarea required value={emails} placeholder="多个邮箱可用逗号或换行分隔" onChange={e=>setEmails(e.target.value)}/></label>
        {!project&&<label>新成员账户角色<select value={role} onChange={e=>setRole(e.target.value)}>
          <option value="member">团队成员</option><option value="manager">团队管理员</option></select></label>}
        {project&&<div>项目权限<AccessSelect describe value={access} onChange={setAccess}/></div>}
        <button type="submit" disabled={busy}>{busy?'生成中…':'生成邀请链接'}</button>
        <p>{data.mailReady?'生成后可选择用团队邮箱发送或复制链接。':'尚未配置 SMTP，可先生成链接并单独分享。'}新成员待接受期间预留席位。</p>
      </form>}
      {action==='resource'&&<ResourceForm key={editing?.id??'new'} resource={editing} busy={busy} onSave={v=>save({action,...v})}/>}
    </div>}
    {manage&&receipt&&<EnrollmentNotice result={receipt}/>}
    {manage&&!!links.length&&<InviteLinks key={links[0].path} links={links} activation={activation} initialDelivery={receipt?.delivery} mailReady={receipt?.mailReady??data.mailReady}
      onClose={()=>setLinks([])} onSent={()=>setRevision(n=>n+1)}/>}
    {tab==='members'?<>
      <table className="workspace-table member-list">
        <thead><tr><th>成员 · {members?.length}</th><th>{project?'项目权限':'工作区角色'}</th><th>账号状态</th>{!project&&manage&&personal&&<th>工作日历</th>}{project&&manage&&<th>操作</th>}</tr></thead>
        <tbody>{members?.map(m=>{
          const mode=memberMode(m),editable=project&&manage&&!m.super&&!m.owner&&m.id!==user?.id
          return <tr key={m.id}>
            <td><div className="directory-person"><i aria-hidden="true">{m.username.slice(0,1).toUpperCase()}</i>
              <div><strong>{m.displayName||m.username}</strong>{m.displayName&&m.displayName!==m.username&&<span> · @{m.username}</span>}{m.id===user?.id&&<span>（我）</span>}{m.email&&<small>{m.email}</small>}</div>
            </div></td>
            <td>{project?(editable&&!m.firstLogin&&m.role!=='viewer'&&m.role!=='owner'?<AccessSelect managerOption value={mode} disabled={busy} label={m.username+'的项目权限'}
              onChange={next=>save({action:'grant',members:[m.id],...grantOptions(next)})}/>:
              <strong>{m.owner?'项目所有者':m.role==='owner'?'工作区所有者':rightTitle(mode)}</strong>):
              m.super?'超级管理员':roles[m.role]}
              {project&&!m.owner&&<small>{m.role==='owner'?'可查看和编辑本工作区全部项目':rightDescription(mode)}</small>}
            </td>
            <td>{m.pending?<span className="member-state waiting">待激活</span>:m.firstLogin?
               <span className="member-state waiting">使用初始密码</span>:<span className="member-state">已激活</span>}
              <ResourceLoadLink kind="member" id={m.id} name={m.username}/></td>
            {!project&&manage&&personal&&<td className="member-availability"><MemberCalendar member={m} onChanged={()=>setRevision(n=>n+1)}/></td>}
            {project&&manage&&<td>{m.pending&&m.canActivate&&<button disabled={busy}
              title="旧链接将立即失效" onClick={()=>save({action:'activationLink',member:m.id})}>生成激活链接</button>}
            {editable&&<button disabled={busy}
              onClick={()=>confirm(m.role==='owner'?'将 '+m.username+' 移出项目人员列表？该账号作为工作区所有者仍可访问本项目。':'移除 '+m.username+' 的项目访问权限？')&&save({action:'removeFromProject',member:m.id})}>移出项目</button>}</td>}
          </tr>
        })}</tbody>
      </table>
      {members?.length===0&&<p className="directory-note">{search?'没有匹配的成员':'该项目还没有成员'}</p>}
      {manage&&data.invites.length>0&&<>
        <h3>待处理邀请 · {data.invites.length}</h3>
        {data.invites.some(i=>i.activation_user_id)&&<p className="directory-note">更新激活链接会使旧链接失效。撤销链接后仍保留任务和预留席位，移出工作区可释放席位。</p>}
        <table className="workspace-table member-list pending-list">
          <thead><tr><th>邮箱 / 范围</th><th>角色</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>{data.invites.map(i=><tr key={i.id}>
            <td>{i.email}<small>{i.project_name??'工作区'}</small>{i.conversion_name&&<small>转换自「{i.conversion_name}」</small>}</td>
            <td>{i.project_name?rightTitle(i.project_right??i.access_mode):roles[i.account_role]}</td>
            <td><span className={'member-state '+(i.status==='expired'?'expired':'waiting')}>{i.status==='expired'?'已过期':i.activation_user_id?'待激活':'待接受'}</span>
              {i.status!=='expired'&&<small>{i.sent_at?'邮件已提交':'未通过邮箱发送'} · {new Date(i.expires_at).toLocaleDateString('zh-CN')} 到期</small>}
            </td>
            <td>{(!i.activation_user_id||!project||data.members.some(m=>m.id===i.activation_user_id&&m.canActivate))&&
              <button disabled={busy} onClick={()=>save({action:'renew',invite:i.id})}>更新链接</button>}
              <button disabled={busy} onClick={()=>save({action:'revoke',invite:i.id})}>撤销</button></td>
          </tr>)}</tbody>
        </table>
      </>}
    </>:
      <table className="workspace-table"><thead><tr><th>虚拟资源</th><th>类型</th>{budgets&&<th>费率</th>}<th>工作日</th>{manage&&<th>操作</th>}</tr></thead><tbody>{data.resources.filter(r=>r.name.toLowerCase().includes(search.toLowerCase())).map(r=><tr key={r.id}><td>{r.name}{r.kind==='labor'&&<ResourceLoadLink kind="virtual" id={r.id} name={r.name}/>}</td><td>{RESOURCE_KINDS[r.kind]}</td>{budgets&&<td>{r.rate} {costUnit[r.kind]}</td>}<td>{r.workdays?.map(day=>'日一二三四五六'[day]).join('、')}{r.kind==='labor'&&<small>{r.capacity} 小时/天</small>}</td>{manage&&<td><button onClick={()=>{open('resource');setEditing(r)}}>编辑</button></td>}</tr>)}</tbody></table>}
    </>}
  </section>
}
function ResourceForm({resource,busy,onSave}:{resource:VirtualResource|null;busy:boolean;onSave:(v:Record<string,unknown>)=>Promise<boolean>}){
  const budgets=useBenefit('budget')
  const [kind,setKind]=useState<ResourceKind>(resource?.kind??'labor')
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();const d=new FormData(e.currentTarget);void onSave({resource:resource?.id,name:d.get('name'),kind,rate:Number(d.get('rate')),capacity:Number(d.get('capacity')),workdays:d.getAll('day').map(Number)})}
  return <form onSubmit={submit}><label>资源名称<input name="name" required maxLength={100} defaultValue={resource?.name}/></label><label>资源类型<select value={kind} onChange={e=>setKind(e.target.value as ResourceKind)}>{Object.entries(RESOURCE_KINDS).filter(([key])=>budgets||key!=='fixed').map(([key,v])=><option key={key} value={key}>{v}</option>)}</select></label>{budgets&&<label>费率（{costUnit[kind]}）<input name="rate" type="number" step=".01" min={0} required defaultValue={resource?.rate??0}/></label>}<label>每日容量（小时）<input name="capacity" type="number" min={0} max={24} step=".01" required defaultValue={resource?.capacity??8}/></label><fieldset><legend>工作日</legend>{[1,2,3,4,5,6,0].map(d=><label key={d}><input type="checkbox" name="day" value={d} defaultChecked={(resource?.workdays??[1,2,3,4,5]).includes(d)}/>{'日一二三四五六'[d]}</label>)}</fieldset><button disabled={busy}>保存资源</button></form>
}
