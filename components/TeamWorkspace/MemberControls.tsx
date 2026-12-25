'use client'
import {useState} from 'react'
import {isProjectRight,PROJECT_RIGHTS,type ProjectRight} from '@/lib/projectRights'
import type {CreatedInvitation,EnrollmentResult} from '@/lib/projectEnrollment'
import {postTeam} from '@/lib/client/teamRequest'

export type DirectoryMember={
  calendar?:import('@/lib/workloadCalendar').Availability|null; calendarRevision?:number
  id:string; username:string; email:string|null; role:string; access:'view'|'edit'|null
  pending?:boolean; firstLogin?:boolean; canActivate?:boolean; displayName?:string|null
  project_right?:ProjectRight|null; owner?:boolean; super:boolean; projectManager?:boolean
}
export type InviteLink=CreatedInvitation

export function memberMode(m:DirectoryMember) {
  if(m.role==='viewer') return 'view'
  if(m.projectManager && !m.project_right) return 'manager'
  return m.project_right??m.access??'view'
}
export function rightTitle(mode:string) {
  return isProjectRight(mode)?PROJECT_RIGHTS[mode].label:
    mode==='manager'?'项目经理':mode==='edit'?'可编辑':'只读'
}
export function rightDescription(mode:string) {
  return isProjectRight(mode)?PROJECT_RIGHTS[mode].help:
    mode==='manager'?'编辑排期并核对项目进度':mode==='edit'?'保留原有的项目编辑权限':'可以查看项目，不能修改任务或评论'
}
export function grantOptions(mode:string) {
  return {access:mode==='manager'?'edit':mode,projectManager:mode==='manager'}
}

export function AccessSelect({value,onChange,managerOption=false,label='项目权限',disabled=false,describe=false}:{
  value:string;onChange:(mode:string)=>void;managerOption?:boolean;label?:string;disabled?:boolean;describe?:boolean
}) {
  return <div className="project-right-field">
    <select aria-label={label} value={value} title={rightDescription(value)} disabled={disabled} onChange={e=>onChange(e.target.value)}>
      {Object.entries(PROJECT_RIGHTS).map(([key,role])=><option key={key} value={key}>{role.label}</option>)}
      {managerOption&&<option value="manager">项目经理（核对进度）</option>}
      {value==='edit'&&<option value="edit">可编辑（原权限）</option>}
      <option value="view">只读</option>
    </select>
    {describe&&<small aria-live="polite">{rightDescription(value)}</small>}
  </div>
}

const submitInvite=(link:InviteLink)=>postTeam('/api/team-mail',{action:'send',token:link.path.split('#')[1]})
export type Delivery={sent:boolean;error?:string}

// Submit only in response to a checked form, once the assignment has committed.
// Retrying SMTP must never submit the assignment or issue a second account.
export async function sendActivation(result:EnrollmentResult):Promise<Delivery|undefined>{
  if(!result.created||!result.mailReady||result.links.length!==1)return
  try{
    await submitInvite(result.links[0])
    return {sent:true}
  }catch(e){
    return {sent:false,error:'账号已保存，激活邮件未确认送达。可复制链接或重新发送。'+(e as Error).message}
  }
}

export function InviteLinks({links,mailReady,onSent,onClose,activation=false,initialDelivery,handoff=false,onSending}:{
  links:InviteLink[];mailReady:boolean;onSent?:()=>void;onClose:()=>void;activation?:boolean;initialDelivery?:Delivery;handoff?:boolean;onSending?:(busy:boolean)=>void
}) {
  const [sent,setSent]=useState<string[]>(initialDelivery?.sent?[links[0].email]:[])
  const [copied,setCopied]=useState(''),[error,setError]=useState(initialDelivery?.error??''),[sending,setSending]=useState('')
  async function send(link:InviteLink) {
    setSending(link.email);setError('');onSending?.(true)
    try {
      await submitInvite(link)
      setSent(prev=>[...prev,link.email]);onSent?.()
    }catch(e){setError((e as Error).message)}finally{setSending('');onSending?.(false)}
  }
  const origin=links[0]?.origin||window.location.origin
  const hostname=new URL(origin).hostname
  const local=/^(?:127\.|0\.0\.0\.0$|\[::1\]$|(?:.*\.)?localhost$)/.test(hostname)
  return <section className="team-editor invite-links" aria-live="polite">
    <h3>{activation?'激活链接已生成':'邀请链接已生成'}</h3>
    <p>{mailReady?'可用团队邮箱发送，也可以单独复制链接。':'尚未配置 SMTP，请复制链接发给对应的受邀人。'}{handoff?'请只交给接收人，关闭后可在「账号迁移」中重新生成。':activation?'请仅交给本人，7 天内有效。可在项目「人员」页重新生成。':'链接 7 天内有效，关闭后需重新生成。'}</p>
    {local&&<p className="invite-local-warning"><strong>此链接仅限本机打开。</strong> 邀请其他设备上的成员前，请使用对方能访问的网站地址。</p>}
    {links.map(link=>{
      const url=new URL(link.path,origin).href
      return <div className="directory-tools" key={link.email}>
        <label>{link.email}<input aria-label={link.email+(activation?'的激活链接':'的邀请链接')} readOnly value={url} onFocus={e=>e.target.select()}/></label>
        <button type="button" onClick={async e=>{
          const input=e.currentTarget.parentElement?.querySelector('input')
          setError('')
          try {
            if(!navigator.clipboard)throw new Error()
            await navigator.clipboard.writeText(url)
          }catch{
            input?.select()
            if(!input || !document.execCommand('copy')){setError('请手动复制已选中的链接');return}
          }
          setCopied(link.email)
        }}>{copied===link.email?'已复制':'复制链接'}</button>
        {mailReady&&<button className="primary-action" type="button" disabled={!!sending||sent.includes(link.email)}
          onClick={()=>void send(link)}>{sent.includes(link.email)?'邮件已提交':sending===link.email?'发送中…':'用团队邮箱发送'}</button>}
      </div>
    })}
    {error&&<p role="alert">{error}</p>}
    <button type="button" className="editor-close" aria-label="关闭邀请链接" disabled={!!sending} onClick={onClose}>×</button>
  </section>
}
