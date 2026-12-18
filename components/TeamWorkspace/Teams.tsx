'use client'
import {PLAN_NAMES} from '@/lib/subscription'
import TeamDirectory from './TeamDirectory'
import PersonalPassword from './PersonalPassword'
import {useEffect,useState} from 'react'
import {useAppDispatch,useAppSelector} from '@/store/hooks'
import {setCredentials} from '@/store/slices/authSlice'
import {setProjects} from '@/store/slices/projectSlice'
import type {User} from '@/types'
import {teamRequest,postTeam} from '@/lib/client/teamRequest'
const roles={platform:'系统管理',owner:'所有者',manager:'团队管理员',member:'成员',viewer:'只读成员'} as const
type Role=keyof typeof roles
interface Directory {current:string;teams:{id:string;name:string;role:Role}[];members:{id:string;username:string;pending?:boolean;role:Role}[]}
export default function Teams({onEnter,onSubscription}:{onEnter:()=>void;onSubscription:()=>void}) {
  const user=useAppSelector(s=>s.auth.user)!
  const dispatch=useAppDispatch()
  const [data,setData]=useState<Directory|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [revision,setRevision]=useState(0),[name,setName]=useState(''),[code,setCode]=useState(''),[invitation,setInvitation]=useState(''),[role,setRole]=useState('member')
  useEffect(()=>{let current=true;teamRequest<Directory>('/api/teams').then(d=>current&&setData(d)).catch(e=>current&&setError(e.message));return()=>{current=false}},[revision,user.teamId])
  const current=data?.teams.find(t=>t.id===data.current)
  const manage=user.role==='administrator'||user.teamRole==='manager'||user.teamRole==='owner'
  async function act(action:string,values:Record<string,string>) {
    if (busy) return
    setBusy(true);setError('')
    try{
      if(['create','join','switch'].includes(action)){
        const session=await postTeam<{user:User;token:string}>('/api/teams',{action,...values})
        dispatch(setProjects([]));dispatch(setCredentials(session));onEnter()
      }else if(action==='invite'){
        const result=await postTeam<{code:string}>('/api/teams',{action,...values});setInvitation(result.code)
      }else{await postTeam('/api/teams',{action,...values});setRevision(n=>n+1)}
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const sub=user.subscription
  return <section className="team-management">
    <PersonalPassword key={user.id}/>
    {sub&&<div className="sub-access"><strong>会员与订阅</strong><span>{sub.expired?'已到期':PLAN_NAMES[sub.plan]+(sub.daysLeft!==null?' · 本期剩余 '+sub.daysLeft+' 天':' · 长期有效')}</span>
      <button onClick={onSubscription}>{sub.expired?'恢复会员':'查看套餐'}</button></div>}
    {!sub?.expired&&manage&&<TeamDirectory key={user.teamId+String(revision)}/>}<details open={!manage||!!sub?.expired}><summary>工作区设置</summary><div className="team-picker">{data?.teams.map(t=><button disabled={busy||t.id===data.current} key={t.id} onClick={()=>act('switch',{team:t.id})}>{t.name} · {roles[t.role]}</button>)}</div>
    <div className="team-forms">{user.role!=='view'&&<form onSubmit={e=>{e.preventDefault();void act('create',{name})}}><h3>创建团队</h3><input required maxLength={100} aria-label="团队名称" placeholder="团队名称" value={name} onChange={e=>setName(e.target.value)}/><button disabled={busy}>创建并进入</button></form>}
    <form onSubmit={e=>{e.preventDefault();void act('join',{code})}}><h3>加入团队</h3><input required aria-label="团队邀请码" placeholder="团队邀请码" value={code} onChange={e=>setCode(e.target.value)}/><button disabled={busy}>加入</button></form></div>
    {error&&<p role="alert">{error}</p>}
    {manage&&current&&<h3>{current.name} · 成员</h3>}
    {!sub?.expired&&user.role==='administrator'&&<div className="resource-tools"><select aria-label="邀请角色" value={role} onChange={e=>setRole(e.target.value)}><option value="member">成员</option><option value="viewer">只读成员</option></select><button disabled={busy} onClick={()=>act('invite',{role})}>生成邀请码</button>{invitation&&<label>7 天内有效，可使用一次 <input readOnly value={invitation} onFocus={e=>e.target.select()}/></label>}</div>}
    {manage&&<table className="workspace-table"><thead><tr><th>成员</th><th>角色</th><th>操作</th></tr></thead><tbody>{data?.members.map(m=>{
      const editable=manage&&!sub?.expired&&m.id!==user.id&&m.role!=='owner'
      return <tr key={m.id}><td>{m.username}{m.pending&&<span className="enroll-badge">待激活</span>}</td><td>{editable?<select aria-label={m.username+'的团队角色'} disabled={busy||m.pending} value={m.role} onChange={e=>act('role',{user:m.id,role:e.target.value})}>{(m.role==='owner'?['owner','manager','member','viewer'] as const:['manager','member','viewer'] as const).map(k=><option value={k} key={k}>{roles[k]}</option>)}</select>:roles[m.role]}</td>
        <td>{editable&&<button disabled={busy} onClick={()=>confirm(m.pending?'移出该待激活成员并使激活链接失效？该账号的预留席位将被释放。':'将该成员移出当前团队并撤销项目访问权限？')&&act('remove',{user:m.id})}>移出团队</button>}</td></tr>})}</tbody></table>}
  </details></section>
}
