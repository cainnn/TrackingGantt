'use client'
import {useRef,useState,type FormEvent} from 'react'
import {canManageOwnPassword,firstPasswordError} from '@/lib/firstPassword'
import {postTeam} from '@/lib/client/teamRequest'
import {useAppDispatch,useAppSelector} from '@/store/hooks'
import {setCredentials} from '@/store/slices/authSlice'
import type {User} from '@/types'
import WorkspaceIcon from '../WorkspaceIcon'
import './personal-password.css'

const fields=[
  ['currentPassword','当前密码','current-password'],
  ['newPassword','新密码','new-password'],
  ['confirmPassword','确认新密码','new-password'],
] as const

export default function PersonalPassword(){
  const user=useAppSelector(s=>s.auth.user)
  const dispatch=useAppDispatch()
  const dialog=useRef<HTMLDialogElement>(null)
  const [busy,setBusy]=useState(false),[success,setSuccess]=useState(false)
  const [error,setError]=useState(''),[visible,setVisible]=useState('')
  if(!user||!canManageOwnPassword(user.username,user.viewProjectId))return null
  const {username}=user

  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(busy)return
    const form=e.currentTarget
    const data=new FormData(form)
    const currentPassword=String(data.get('currentPassword')??''),newPassword=String(data.get('newPassword')??'')
    const invalid=firstPasswordError(username,currentPassword,newPassword)
    if(invalid)return setError(invalid)
    if(newPassword!==data.get('confirmPassword'))return setError('两次输入的新密码不一致')
    setError('');setVisible('');setBusy(true)
    try{
      const session=await postTeam<{user:User;token:string}>('/api/auth/password',{currentPassword,newPassword})
      dispatch(setCredentials(session))
      dialog.current?.close()
      setSuccess(true)
    }catch(err){
      setError((err as Error).message||'未能修改密码，请重试')
    }finally{setBusy(false)}
  }

  return <div className="personal-password">
    <div className="personal-identity"><WorkspaceIcon name="user" size={17}/><strong>个人账号</strong>
      <span>{username}</span>
      <button type="button" onClick={()=>{setSuccess(false);dialog.current?.showModal()}}>
        <WorkspaceIcon name="lock" size={15}/>修改密码
      </button>
    </div>
    {success&&<p className="password-saved" role="status"><WorkspaceIcon name="check" size={16}/>密码已修改，其他设备需重新登录。</p>}
    <dialog ref={dialog} aria-labelledby="password-title" aria-describedby="password-notice"
      onCancel={e=>{if(busy)e.preventDefault()}}
      onClose={()=>{dialog.current?.querySelector('form')?.reset();setError('');setVisible('')}}>
      <form onSubmit={submit} onInput={()=>setError('')}>
        <div className="password-heading"><h2 id="password-title">修改密码</h2>
          <button type="button" aria-label="关闭" disabled={busy} onClick={()=>dialog.current?.close()}><WorkspaceIcon name="close"/></button>
        </div>
        <p id="password-notice">修改 <strong>{username}</strong> 的登录密码。当前设备会保持登录，其他设备需用新密码重新登录。</p>
        <input type="text" name="username" autoComplete="username" value={username} readOnly hidden/>
        {fields.map(([name,label,autoComplete])=><div key={name} className="password-field">
          <label htmlFor={'personal-'+name}>{label}</label>
          <div><input id={'personal-'+name} name={name} type={visible===name?'text':'password'} required
            aria-describedby={name==='newPassword'?'password-rules':undefined} autoComplete={autoComplete}
            autoCapitalize="none" spellCheck={false} readOnly={busy}/>
            <button type="button" aria-label={(visible===name?'隐藏':'显示')+label} aria-pressed={visible===name}
              disabled={busy} onClick={()=>setVisible(visible===name?'':name)}>
              <WorkspaceIcon name={visible===name?'eyeOff':'eye'} size={17}/>
            </button>
          </div>
          {name==='newPassword'&&<small id="password-rules">至少 12 个字符，最多 72 个 UTF-8 字节。</small>}
        </div>)}
        {error&&<p role="alert">{error}</p>}
        <div className="password-actions">
          <button disabled={busy} type="button" onClick={()=>dialog.current?.close()}>取消</button>
          <button disabled={busy} type="submit">{busy?'正在保存…':'保存新密码'}</button>
        </div>
      </form>
    </dialog>
  </div>
}
