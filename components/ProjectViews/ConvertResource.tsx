'use client'
import {useEffect,useRef,useState} from 'react'
import type {VirtualResource} from '@/lib/teamWorkspace'
import {postTeam,projectCandidates,teamRequest,type ProjectCandidate} from '@/lib/client/teamRequest'
import {AccessSelect,InviteLinks,memberMode,rightTitle,type DirectoryMember,type InviteLink} from '../TeamWorkspace/MemberControls'

interface Directory {
  members:DirectoryMember[]; mailReady:boolean
  invites:{email:string;conversion_resource_id:string|null;status:string}[]
}
interface Props {
  project:string; source:VirtualResource; revision:number; count:number
  onClose:()=>void; onSuccess:(ids:string[],name:string)=>void
}
export default function ConvertResource({project,source,revision,count,onClose,onSuccess}:Props) {
  const ref=useRef<HTMLDialogElement>(null)
  const [directory,setDirectory]=useState<Directory>()
  const [candidates,setCandidates]=useState<ProjectCandidate[]>([])
  const [method,setMethod]=useState<'existing'|'invite'>('existing')
  const [access,setAccess]=useState('limited'),[member,setMember]=useState(''),[email,setEmail]=useState('')
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[links,setLinks]=useState<InviteLink[]>([])
  useEffect(()=>{
    let current=true
    const dialog=ref.current!
    dialog.showModal()
    Promise.all([teamRequest<Directory>('/api/team-directory?project='+project),projectCandidates(project)])
      .then(([info,team])=>{if(current){setDirectory(info);setCandidates(team)}})
      .catch(e=>{if(current)setError(e.message)})
    return ()=>{current=false;dialog.close()}
  },[project])
  const assigned=directory?.members.find(m=>m.id===member)
  const viewer=!!candidates.find(m=>m.id===member)?.viewer
  const pending=directory?.invites.find(i=>i.conversion_resource_id===source.id&&i.status!=='expired')
  async function confirm() {
    if(busy||!directory||pending)return
    setBusy(true);setError('')
    try{
      const result=await postTeam<{links?:InviteLink[];transferred?:string[];username?:string}>('/api/team-directory',{
        action:'convert',project,resource:source.id,resourceRevision:revision,access,
        ...(method==='existing'?{member}:{emails:email}),
      })
      if(result.links)setLinks(result.links)
      else if(result.transferred&&result.username)onSuccess(result.transferred,result.username)
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  return <dialog className="convert-form" ref={ref} aria-labelledby="convert-title"
    onCancel={e=>{e.preventDefault();if(!busy)onClose()}}>
    <header><h3 id="convert-title">转换为真实用户</h3>
      <button type="button" aria-label="关闭转换" disabled={busy} onClick={onClose}>×</button>
    </header>
    <div className="transfer-summary"><strong>{source.name}</strong><span>{count} 项任务</span></div>
    <p>仅转交本项目的分配、工时与成本。工作区资源库及其他项目保持不变。</p>
    {error&&<p role="alert">{error}</p>}
    {!directory?!error&&<p role="status">正在读取团队成员…</p>:pending?
      <p role="status">已邀请 {pending.email} 接手任务。可到「人员 → 团队成员」查看或撤销邀请。</p>:
      links.length?<InviteLinks links={links} mailReady={directory.mailReady} onClose={onClose}/>:
      <form onSubmit={e=>{e.preventDefault();void confirm()}}>
        <div className="resource-tabs" aria-label="转换方式">
          <button type="button" aria-pressed={method==='existing'} onClick={()=>{setMethod('existing');setError('')}}>已有成员</button>
          <button type="button" aria-pressed={method==='invite'} onClick={()=>{setMethod('invite');setError('')}}>邀请新成员</button>
        </div>
        {method==='existing'?<label>选择接手成员
          <select required value={member} onChange={e=>setMember(e.target.value)}>
            <option value="">请选择团队成员</option>
            <optgroup label="已在项目中">{directory.members.map(m=><option key={m.id} value={m.id}>{m.username}</option>)}</optgroup>
            {candidates.length>0&&<optgroup label="工作区成员（将加入项目）">
              {candidates.map(m=><option key={m.id} value={m.id}>{m.username}{m.workspaceOwner?'（工作区所有者）':m.viewer?'（只读）':''}</option>)}
            </optgroup>}
          </select>
        </label>:<label>受邀人邮箱<input type="email" required value={email} placeholder="请输入对方的邮箱地址" autoComplete="off" onChange={e=>setEmail(e.target.value)}/></label>}
        {method==='existing'&&viewer?<p>该工作区成员拥有只读权限，加入项目后只能查看。</p>:method==='existing'&&assigned?<p>保留{assigned.owner?'项目所有者':assigned.super?'超级管理员':rightTitle(memberMode(assigned))}权限。同一任务的已有工时将合并。</p>:
          (method==='invite'||member)&&<div>项目权限<AccessSelect describe value={access} onChange={setAccess}/></div>}
        {method==='invite'&&<p>新成员接受邀请后再转交当时的任务。此前仍可使用虚拟资源。新账号将占用一个席位。</p>}
        <footer>
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button className="primary-action" type="submit" disabled={busy||(method==='existing'?!member:!email.trim())}>
            {busy?'正在处理…':method==='invite'?'生成转换邀请':assigned?'确认转交':'加入项目并转交'}
          </button>
        </footer>
      </form>}
  </dialog>
}
