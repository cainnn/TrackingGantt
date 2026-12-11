'use client'
import {useEffect,useState} from 'react'
import {useRouter} from 'next/navigation'
import {useAppDispatch} from '@/store/hooks'
import {setCredentials} from '@/store/slices/authSlice'
import {setProjects} from '@/store/slices/projectSlice'

async function requestInvite(action:string,token:string,credentials?:{username:string;password:string}) {
  const response=await fetch('/api/team-invitations/accept',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,token,...credentials})})
  const result=await response.json()
  if(!result.ok) throw new Error(result.error)
  return result.value
}
export default function InvitePage(){
  const [invite,setInvite]=useState<{team:string;project:string|null;projectId:string|null;email:string;existing:boolean}|null>(null)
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
  return <main className="invite-page"><section className="team-panel"><h1>{invite?'加入 '+invite.team:'团队邀请'}</h1>
    {error&&<p role="alert">{error}</p>}{!invite&&!error&&<p>正在读取邀请…</p>}
    {invite&&<form onSubmit={async e=>{
      e.preventDefault();const values=new FormData(e.currentTarget);setError('');setBusy(true)
      try{const result=await requestInvite('accept',token,{username:String(values.get('username')??''),password:String(values.get('password'))})
        dispatch(setProjects([]));dispatch(setCredentials(result));router.replace(invite.projectId?'/projects/'+invite.projectId:'/dashboard?view=mine')
      }catch(err){setError((err as Error).message)}finally{setBusy(false)}
    }}><p>{invite.email}{invite.project&&' · '+invite.project}</p>
    {!invite.existing&&<label>用户名<input name="username" autoComplete="username" required maxLength={50}/></label>}
    <label>{invite.existing?'账号密码':'设置密码'}<input name="password" type="password" required autoComplete={invite.existing?'current-password':'new-password'}/></label>
    <button disabled={busy}>{invite.existing?'登录并接受邀请':'注册并接受邀请'}</button></form>}</section></main>
}
