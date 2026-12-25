'use client'
import {useEffect,useState} from 'react'
import {useRouter} from 'next/navigation'
import {useAppDispatch} from '@/store/hooks'
import {setCredentials} from '@/store/slices/authSlice'
import { PROJECT_RIGHTS,isProjectRight } from '@/lib/projectRights'
import {setProjects} from '@/store/slices/projectSlice'

async function requestInvite(action:string,token:string,credentials?:{username:string;password:string;acceptOwnership:boolean}) {
  const response=await fetch('/api/team-invitations/accept',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,token,...credentials})})
  const result=await response.json()
  if(!result.ok) throw new Error(result.error)
  return result.value
}
export default function InvitePage(){
  const [invite,setInvite]=useState<{team:string;project:string|null;projectId:string|null;email:string;existing:boolean;activation?:boolean;username?:string;projectRight:string;accountRole:string;conversion?:string;handoff?:boolean;taskCount?:number;suggestedName?:string}|null>(null)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  const router=useRouter(),dispatch=useAppDispatch()
  const [token,setToken]=useState('')
  useEffect(()=>{
    const change=()=>{setInvite(null);setError('');setToken(window.location.hash.slice(1));if(!window.location.hash)setError('邀请链接无效')}
    change();window.addEventListener('hashchange',change)
    return()=>window.removeEventListener('hashchange',change)
  },[])
  useEffect(()=>{
    if(!token)return
    let current=true
    requestInvite('preview',token).then(v=>current&&setInvite(v)).catch(e=>current&&setError(e.message))
    return()=>{current=false}
  },[token])
  return <main className="invite-page"><section className="team-panel"><h1>{invite?.activation?'激活账号':invite?'加入 '+invite.team:'团队邀请'}</h1>
    {error&&<p role="alert">{error}</p>}{!invite&&!error&&<p>正在读取邀请…</p>}
    {invite&&<form onSubmit={async e=>{
      e.preventDefault();const values=new FormData(e.currentTarget);setError('');setBusy(true)
      try{const result=await requestInvite('accept',token,{username:String(values.get('username')??''),password:String(values.get('password')),acceptOwnership:invite.handoff===true})
        dispatch(setProjects([]));dispatch(setCredentials(result));router.replace(invite.projectId?'/projects/'+invite.projectId:'/dashboard')
      }catch(err){setError((err as Error).message)}finally{setBusy(false)}
    }}><p>{invite.email}{invite.project&&' · '+invite.project}</p>
    {invite.project?<div className="invite-scope"><strong>{invite.handoff?'项目所有者':isProjectRight(invite.projectRight)?PROJECT_RIGHTS[invite.projectRight].label:invite.projectRight==='edit'?'可编辑':'只读'}</strong>
      {invite.handoff&&<p>激活后，你将接管「{invite.project}」。项目历史、任务责任人和已登记工时保持不变。</p>}
      {isProjectRight(invite.projectRight)&&<p>{PROJECT_RIGHTS[invite.projectRight].help}</p>}
      {invite.conversion&&<p>接受后将接手本项目中「{invite.conversion}」的任务和工时。</p>}
      {!!invite.taskCount&&<p>接受后将负责 {invite.taskCount} 项任务，可在「我的任务」中查看。</p>}
      {invite.existing&&<p>如果你已加入该项目，会保留现有权限。</p>}</div>
      :<p>工作区{invite.accountRole==='manager'?'管理员':'成员'}邀请。项目权限由管理员另行分配。</p>}
    {invite.activation&&<div className="invite-scope"><strong>用户名　{invite.username}</strong>
      <p>你已加入「{invite.team}」。设置密码后即可查看已分配的任务和工时。</p></div>}
    {!invite.existing&&!invite.activation&&<label>用户名<input name="username" autoComplete="username" defaultValue={invite.suggestedName} required maxLength={50}/></label>}
    <label>{invite.existing?'账号密码':'设置密码'}<input name="password" type="password" required maxLength={256} autoComplete={invite.existing?'current-password':'new-password'}/></label>
    <button disabled={busy}>{busy?'正在处理…':invite.handoff?'激活账号并接管项目':invite.activation?'设置密码并激活':invite.existing?'登录并接受邀请':'注册并接受邀请'}</button></form>}</section></main>
}
