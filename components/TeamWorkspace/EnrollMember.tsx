'use client'
import {useState} from 'react'
import type {ProjectCandidate} from '@/lib/client/teamRequest'
import type {EnrollmentInput,EnrollmentResult,EnrollmentTask} from '@/lib/projectEnrollment'
import {AccessSelect} from './MemberControls'

type Props={
  task?:EnrollmentTask; initial?:string; candidate?:ProjectCandidate
  busy:boolean; error?:string; mailReady?:boolean; sending?:boolean; onCancel:()=>void
  onEnroll:(input:EnrollmentInput,hours:number,sendMail:boolean)=>void
}

export function EnrollMember({task,initial='',candidate,busy,error,mailReady,sending,onCancel,onEnroll}:Props) {
  const [access,setAccess]=useState('limited')
  const seed=initial.trim()
  const emailSearch=seed.includes('@')
  return <form className="enroll-member" onSubmit={e=>{
    e.preventDefault()
    if(busy)return
    const data=new FormData(e.currentTarget)
    const input:EnrollmentInput=candidate
      ?{memberId:candidate.id,access:candidate.viewer?'view':access}
      :{name:String(data.get('name')).trim(),email:String(data.get('email')).trim(),access}
    onEnroll(input,task?.automatic?task.hours:Number(data.get('hours')),!!mailReady&&!candidate&&data.has('sendMail'))
  }}>
    <h3>{candidate?'从工作区添加':'新建成员'}</h3>
    {candidate?<p className="enroll-identity"><strong>{candidate.username}</strong>
      <span>{candidate.pending?'待激活 · 沿用原账号和激活链接':'工作区已有账号'}</span></p>:
      <div className="enroll-fields">
        <label>姓名<input name="name" autoComplete="off" required maxLength={50} autoFocus={emailSearch||!seed}
          placeholder="成员姓名" defaultValue={emailSearch?'':seed.slice(0,50)}/></label>
        <label>邮箱<input name="email" type="email" autoComplete="off" required maxLength={254} autoFocus={!emailSearch&&!!seed}
          placeholder="用于激活和登录" defaultValue={emailSearch?seed:''}/></label>
      </div>}
    <div className="enroll-access">
      {candidate?.workspaceOwner?<p>工作区所有者可查看和编辑全部项目。</p>:
        <div>项目权限<AccessSelect describe={!candidate?.viewer} disabled={busy||candidate?.viewer} value={candidate?.viewer?'view':access} onChange={setAccess}/>
          {candidate?.viewer&&<small>工作区只读成员加入后可查看此项目的全部任务。</small>}</div>}
      {task&&<label>预计总工时（小时）<input type="number" name="hours" min="0" max="100000" step=".01"
        required disabled={task.automatic} defaultValue={task.hours}/>
        {task.automatic&&<small>按工期和可用工时自动计算</small>}</label>}
    </div>
    {!candidate&&<p className="enroll-note">新账号预留 1 个席位，加入后即可分配任务，本人设置密码后才能登录。工作区已有此邮箱时复用账号，保留已有项目权限。</p>}
    {!candidate&&mailReady&&<label className="enroll-send"><input type="checkbox" name="sendMail" disabled={busy}/>
      新账号创建后，用团队邮箱发送激活链接</label>}
    {error&&<p role="alert">{error}</p>}
    <footer>
      <button type="button" onClick={onCancel} disabled={busy}>取消</button>
      <button type="submit" disabled={busy}>{sending?'正在提交邮件…':busy?'正在保存…':task?candidate?'加入并分配':'新建并分配':'新建并加入项目'}</button>
    </footer>
  </form>
}

export function EnrollmentNotice({result,assigned=false}:{result:EnrollmentResult;assigned?:boolean}) {
  const {created,joined,member}=result
  return <div className="enrollment-notice" role="status">
    <strong>{assigned?'已分配给 '+member.username:member.username+(joined?' 已加入项目':' 已在项目中')}</strong>
    <p>{created?'账号待激活。请将激活链接交给本人，设置密码后即可登录查看任务。':
      (joined?'已复用工作区账号。':'已保留原有账号和项目权限。')+(member.pending?'该账号仍待激活，请使用原激活链接。':'')}</p>
  </div>
}
