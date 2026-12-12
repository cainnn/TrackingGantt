'use client'
import {useEffect,useState,type FormEvent} from 'react'
import {postTeam,teamRequest,projectCandidates,type ProjectCandidate} from '@/lib/client/teamRequest'
import {useAppSelector} from '@/store/hooks'
import {RESOURCE_KINDS,costUnit,type VirtualResource,type ResourceKind} from '@/lib/teamWorkspace'

import TeamMailSettings from './TeamMailSettings'
const roles:Record<string,string>={owner:'团队所有者',manager:'团队管理员',member:'团队成员',viewer:'只读成员'}
type Member={id:string;username:string;email:string|null;role:string;access:'view'|'edit'|null;super:boolean;projectManager?:boolean}
type Invitation={id:string;email:string;account_role:string;access_mode:string;project_name:string|null;status:string}
interface Directory {mailReady:boolean;manage:boolean;members:Member[];invites:Invitation[];resources:VirtualResource[];seats:{active:number;reserved:number;seat_limit:number|null}|null}
function AccessSelect({value,onChange,managerOption=false}:{value:string;onChange:(mode:string)=>void;managerOption?:boolean}){
  return <select aria-label="项目权限" value={value} onChange={e=>onChange(e.target.value)}><option value="edit">可编辑</option>{managerOption&&<option value="manager">项目经理（核对进度）</option>}<option value="view">只读</option></select>
}
export default function TeamDirectory({project,onChanged,readOnly=false}:{project?:string;onChanged?:()=>void;readOnly?:boolean}){
  const user=useAppSelector(s=>s.auth.user)
  const [data,setData]=useState<Directory|null>(null),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [tab,setTab]=useState('members'),[action,setAction]=useState(''),[search,setSearch]=useState(''),[access,setAccess]=useState('edit'),[role,setRole]=useState('member'),[emails,setEmails]=useState('')
  const [sent,setSent]=useState<string[]>([])
  const [links,setLinks]=useState<{email:string;path:string}[]>([]),[copied,setCopied]=useState('')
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
  async function save(values:Record<string,unknown>){
    if(busy)return false
    setError('');setBusy(true)
    try{setSent([]);const result=await postTeam<{links?:{email:string;path:string}[]}>('/api/team-directory',{...values,project});setLinks(result?.links??[]);setCopied('');setRevision(n=>n+1);onChanged?.();setAction('');setEditing(null);setEmails('');setSelected([]);return true}
    catch(e){setError((e as Error).message);return false}finally{setBusy(false)}
  }
  const manage=data?.manage&&!readOnly
  const members=data?.members.filter(m=>[m.username,m.email].some(value=>value?.toLowerCase().includes(search.toLowerCase())))
  const seats=data?.seats
  function open(mode:string){setAction(mode);setError('');setSelected([]);setEditing(null);setLinks([]);setCopied('');setAccess('edit');setRole('member')}
  return <section className="team-panel">
    <div className="view-heading"><h2>{project?'项目成员':'团队与资源'}</h2>
    {!project&&<div className="resource-tabs">{[['members','团队成员'],['resources','虚拟资源']].map(([key,title])=><button key={key} aria-pressed={tab===key} onClick={()=>{setTab(key);open('');setSearch('')}}>{title}</button>)}</div>}</div>
    {error&&<p role="alert">{error}</p>}
    {!data?<p>正在读取团队目录…</p>:<>
    {!project&&seats&&<div className="seat-summary"><span>已激活 <strong>{seats.active}</strong></span><span>邀请预留 <strong>{seats.reserved}</strong></span><span>可用席位 <strong>{seats.seat_limit===null?'不限':seats.seat_limit-seats.active-seats.reserved}</strong></span>{user?.role==='administrator'&&<button onClick={()=>open('seats')}>设置席位</button>}{user?.role==='administrator'&&<button onClick={()=>open(action==='mail'?'':'mail')}>发件邮箱设置</button>}</div>}
    <div className="directory-tools"><input type="search" placeholder={tab==='resources'?'搜索虚拟资源':'搜索成员'} aria-label="搜索团队目录" value={search} onChange={e=>setSearch(e.target.value)}/>
      {manage&&tab==='members'&&<>{project&&<button onClick={()=>open('grant')}>从工作区添加</button>}<button onClick={()=>open('invite')}>邀请成员</button></>}
      {manage&&tab==='resources'&&<button onClick={()=>open('resource')}>＋ 创建虚拟资源</button>}</div>
    {action==='mail'&&manage&&<TeamMailSettings onSaved={()=>setRevision(n=>n+1)}/>}
    {action&&action!=='mail'&&manage&&<div className="team-editor"><button className="editor-close" onClick={()=>open('')} aria-label="关闭编辑">×</button>
      {action==='seats'&&<form onSubmit={e=>{e.preventDefault();const n=new FormData(e.currentTarget).get('limit');void save({action,limit:n?Number(n):null})}}><label>团队席位上限（留空为不限）<input name="limit" type="number" min={1} defaultValue={seats?.seat_limit??''}/></label><button disabled={busy}>保存席位</button></form>}
      {action==='grant'&&<form onSubmit={e=>{e.preventDefault();void save({action,members:selected,access:access==='manager'?'edit':access,projectManager:access==='manager'})}}><h3>从工作区选择项目成员</h3><div className="member-choices">{candidates?.map(m=><label key={m.id}><input type="checkbox" checked={selected.includes(m.id)} onChange={e=>setSelected(e.target.checked?[...selected,m.id]:selected.filter(v=>v!==m.id))}/>{m.username}</label>)}{!candidates&&<p>正在读取可添加成员…</p>}{candidates?.length===0&&<p>当前工作区的成员均已加入此项目</p>}</div><AccessSelect managerOption value={access} onChange={setAccess}/><button disabled={busy||!selected.length}>加入项目</button></form>}
      {action==='invite'&&<form onSubmit={e=>{e.preventDefault();void save({action,emails,role,access})}}><label>受邀人邮箱<textarea required value={emails} placeholder="多个邮箱可用逗号或换行分隔" onChange={e=>setEmails(e.target.value)}/></label>{!project&&<label>新成员账户角色<select value={role} onChange={e=>setRole(e.target.value)}><option value="member">团队成员</option><option value="manager">团队管理员</option></select></label>}{project&&<label>项目权限<AccessSelect value={access} onChange={setAccess}/></label>}<button disabled={busy}>{busy?'生成中…':'生成邀请链接'}</button></form>}
      {action==='resource'&&<ResourceForm key={editing?.id??'new'} resource={editing} busy={busy} onSave={v=>save({action,...v})}/>}
    </div>}
    {links.length>0&&<div className="team-editor" aria-live="polite"><h3>复制链接并发送给对应的受邀人</h3><p>链接 7 天内有效。</p>{links.map(link=>{
      const url=new URL(link.path,window.location.origin).href
      return <div className="directory-tools" key={link.email}><label>{link.email}<input aria-label={link.email+'的邀请链接'} readOnly value={url} onFocus={e=>e.target.select()}/></label>
        <button onClick={async e=>{const input=e.currentTarget.parentElement?.querySelector('input');try{
          if(navigator.clipboard)await navigator.clipboard.writeText(url)
          else{input?.select();if(!document.execCommand('copy'))throw new Error()}
          setCopied(link.email)
        }catch{input?.select();setError('请复制已选中的链接')}}}>{copied===link.email?'已复制':'复制链接'}</button>
        {data.mailReady&&<button disabled={busy||sent.includes(link.email)} onClick={async()=>{setBusy(true);setError('');try{
          await postTeam('/api/team-mail',{action:'send',token:link.path.split('#')[1]});setSent(prev=>[...prev,link.email])
        }catch(e){setError((e as Error).message)}finally{setBusy(false)}}}>{sent.includes(link.email)?'邮件已提交':'用团队邮箱发送'}</button>}</div>
    })}</div>}
    {tab==='members'?<><table className="workspace-table"><thead><tr><th>成员</th>{!project&&<th>工作区角色</th>}<th>{project?'项目权限':'状态'}</th></tr></thead>
      <tbody>{members?.map(m=><tr key={m.id}><td><strong>{m.username}</strong>{m.email&&<small>{m.email}</small>}</td>{!project&&<td>{m.super?'超级管理员':roles[m.role]}</td>}<td>{project?(manage&&!m.super&&m.role!=='viewer'&&m.id!==user?.id?<AccessSelect managerOption value={m.projectManager?'manager':m.access!} onChange={mode=>save({action:'grant',members:[m.id],access:mode==='manager'?'edit':mode,projectManager:mode==='manager'})}/>:m.access==='view'?'只读':m.projectManager?'项目经理':'可编辑'):'已激活'}{project&&manage&&!m.super&&m.id!==user?.id&&<button disabled={busy} onClick={()=>confirm('移除 '+m.username+' 的项目访问权限？')&&save({action:'removeFromProject',member:m.id})}>移出项目</button>}</td></tr>)}</tbody></table>
      {manage&&data.invites.length>0&&<><h3>待处理邀请</h3><table className="workspace-table"><thead><tr><th>邮箱 / 范围</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>{data.invites.map(i=><tr key={i.id}><td>{i.email}<small>{i.project_name??'整个团队'}</small></td><td>{roles[i.account_role]}{i.project_name&&(i.access_mode==='view'?' · 只读':' · 可编辑')}</td><td>{i.status==='expired'?'已过期':'待接受'}</td><td><button disabled={busy} onClick={()=>save({action:'renew',invite:i.id})}>更新链接</button> <button disabled={busy} onClick={()=>save({action:'revoke',invite:i.id})}>撤销</button></td></tr>)}</tbody></table></>}</>:
      <table className="workspace-table"><thead><tr><th>虚拟资源</th><th>类型</th><th>费率</th><th>工作日</th>{manage&&<th>操作</th>}</tr></thead><tbody>{data.resources.filter(r=>r.name.toLowerCase().includes(search.toLowerCase())).map(r=><tr key={r.id}><td>{r.name}</td><td>{RESOURCE_KINDS[r.kind]}</td><td>{r.rate} {costUnit[r.kind]}</td><td>{r.workdays?.map(day=>'日一二三四五六'[day]).join('、')}</td>{manage&&<td><button onClick={()=>{open('resource');setEditing(r)}}>编辑</button></td>}</tr>)}</tbody></table>}
    </>}
  </section>
}
function ResourceForm({resource,busy,onSave}:{resource:VirtualResource|null;busy:boolean;onSave:(v:Record<string,unknown>)=>Promise<boolean>}){
  const [kind,setKind]=useState<ResourceKind>(resource?.kind??'labor')
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();const d=new FormData(e.currentTarget);void onSave({resource:resource?.id,name:d.get('name'),kind,rate:Number(d.get('rate')),capacity:Number(d.get('capacity')),workdays:d.getAll('day').map(Number)})}
  return <form onSubmit={submit}><label>资源名称<input name="name" required maxLength={100} defaultValue={resource?.name}/></label><label>资源类型<select value={kind} onChange={e=>setKind(e.target.value as ResourceKind)}>{Object.entries(RESOURCE_KINDS).map(([key,v])=><option key={key} value={key}>{v}</option>)}</select></label><label>费率（{costUnit[kind]}）<input name="rate" type="number" step=".01" min={0} required defaultValue={resource?.rate??0}/></label><label>每日容量（小时）<input name="capacity" type="number" min={0} max={24} step=".01" required defaultValue={resource?.capacity??8}/></label><fieldset><legend>工作日</legend>{[1,2,3,4,5,6,0].map(d=><label key={d}><input type="checkbox" name="day" value={d} defaultChecked={(resource?.workdays??[1,2,3,4,5]).includes(d)}/>{'日一二三四五六'[d]}</label>)}</fieldset><button disabled={busy}>保存资源</button></form>
}
