'use client'
import {useEffect,useId,useRef,useState} from 'react'
import {teamRequest} from '@/lib/client/teamRequest'
import type {AssigneeChoice,PersonalSelection} from '@/lib/personalTask'
import {useAppSelector} from '@/store/hooks'
import WorkspaceIcon from './WorkspaceIcon'

interface Props {
  projectId:string
  selection:PersonalSelection
  open:boolean
  onOpen:(open:boolean)=>void
  onChange:(value:PersonalSelection)=>void
}

export default function PersonalTaskAssignee({projectId,selection,open,onOpen,onChange}:Props) {
  const me=useAppSelector(s=>s.auth.user)
  const [members,setMembers]=useState<AssigneeChoice[]>([])
  const [query,setQuery]=useState(''),[active,setActive]=useState(0)
  const [loading,setLoading]=useState(false),[error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const previous=useRef<AssigneeChoice|null>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const search=useRef<HTMLInputElement>(null)
  const invitedName=useRef<HTMLInputElement>(null)
  const invitedEmail=useRef<HTMLInputElement>(null)
  const list=useId()
  const invitation=selection&&'invite' in selection?selection.invite:null
  const chosen=selection&&'member' in selection?selection.member:me
  const label=chosen?.displayName||chosen?.username||'我'
  const status=chosen?.id===me?.id?'（我）':chosen&&'invited' in chosen&&chosen.invited?'（待接受）':
    chosen&&'pending' in chosen&&chosen.pending?'（待激活）':''
  const q=query.trim().normalize('NFKC').toLowerCase()
  const matches=members.filter(m=>!q||[m.displayName,m.username,m.id===me?.id?'我':''].some(
    s=>s?.normalize('NFKC').toLowerCase().includes(q)))
  const highlight=matches[active]

  useEffect(()=>{
    if(!open)return
    search.current?.focus()
    const controller=new AbortController()
    setLoading(true);setError('');setMembers([])
    teamRequest<{members:AssigneeChoice[];invitations:AssigneeChoice[]}>('/api/projects/'+projectId+'/personal-tasks?assignees=1',
      {signal:controller.signal,cache:'no-store'}).then(data=>{
        if(controller.signal.aborted)return
        const ordered=data.members.slice().sort((a,b)=>Number(b.id===me?.id)-Number(a.id===me?.id))
        setMembers([...ordered,...data.invitations]);setLoading(false)
      }).catch(e=>{
        if(controller.signal.aborted)return
        setError(e.message);setLoading(false)
      })
    return ()=>controller.abort()
  },[projectId,open,retry,me?.id])

  function toggle(next:boolean) {
    setQuery('');setActive(0);onOpen(next)
  }
  function select(member:AssigneeChoice) {
    onChange(member.id===me?.id?null:{member})
    toggle(false);trigger.current?.focus()
  }
  function invite() {
    const term=open?query.trim():''
    const email=term.includes('@')
    previous.current=selection&&'member' in selection?selection.member:null
    toggle(false)
    onChange({invite:{name:email?'':term.slice(0,50),email:email?term.slice(0,254):''}})
    requestAnimationFrame(()=>{(term&&!email?invitedEmail:invitedName).current?.focus()})
  }
  function cancelInvite() {
    onChange(previous.current?{member:previous.current}:null)
    requestAnimationFrame(()=>trigger.current?.focus())
  }

  return <div className="personal-assignee" onKeyDown={e=>{
    if(e.key==='Escape' && (open||invitation)){
      e.preventDefault();e.stopPropagation()
      if(invitation)cancelInvite()
      else{toggle(false);trigger.current?.focus()}
    }
  }} onBlur={e=>{if(open&&e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget))toggle(false)}}>
    {invitation?<div className="personal-invite">
      <div><strong>邀请新成员负责此任务</strong>
        <button type="button" onClick={cancelInvite}>取消邀请</button></div>
      <div className="personal-invite-fields">
        <label>姓名<input ref={invitedName} name="inviteName" placeholder="受邀人姓名" maxLength={50} required
          autoComplete="off" value={invitation.name} onChange={e=>onChange({invite:{...invitation,name:e.target.value}})}/></label>
        <label>邮箱<input ref={invitedEmail} name="inviteEmail" type="email" placeholder="name@example.com" maxLength={254} required
          autoComplete="off" value={invitation.email} onChange={e=>onChange({invite:{...invitation,email:e.target.value}})}/></label>
      </div>
      <p>保存后生成邀请链接。对方接受后将以受限成员身份加入本项目，可查看全部任务。新工作区成员会占用一个席位。</p>
    </div>:<>
      <div className="personal-assignee-row">
        <span>责任人</span>
        <button ref={trigger} type="button" aria-expanded={open} aria-label={'选择责任人，当前为'+label}
          className="personal-assignee-trigger" onClick={()=>toggle(!open)}>
          <span className="personal-avatar" aria-hidden="true">{Array.from(label)[0]}</span>
          <span title={chosen?.username}>{label}{status}</span>
          <WorkspaceIcon name="down" size={15}/>
        </button>
        <button className="personal-invite-action" type="button" onClick={invite}>
          <WorkspaceIcon name="plus" size={15}/>邀请成员</button>
      </div>
      {open&&<div className="personal-assignee-options">
        <input ref={search} type="search" role="combobox" aria-label="搜索项目责任人" autoComplete="off"
          aria-controls={list} aria-expanded="true" aria-autocomplete="list"
          aria-activedescendant={highlight?list+highlight.id:undefined}
          placeholder="搜索姓名或用户名" value={query} onChange={e=>{setQuery(e.target.value);setActive(0)}}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing||e.keyCode===229)return
            if(e.key==='Enter'){e.preventDefault();if(highlight)select(highlight);return}
            if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return
            e.preventDefault()
            if(!matches.length)return
            const next=(active+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length
            setActive(next);document.getElementById(list+matches[next].id)?.scrollIntoView({block:'nearest'})
          }}/>
        <div role="listbox" id={list} aria-label="可选责任人">
          {matches.map((m,i)=><button type="button" role="option" key={m.id} id={list+m.id} tabIndex={-1}
            aria-selected={m.id===chosen?.id} data-active={i===active||undefined} onClick={()=>select(m)}>
            <span className="personal-avatar" aria-hidden="true">{Array.from(m.displayName||m.username)[0]}</span>
            <span>{m.displayName||m.username}{m.id===me?.id&&'（我）'}
              {m.displayName&&m.displayName!==m.username&&<small> @{m.username}</small>}{m.pending&&<small> 待激活</small>}{m.invited&&<small> 待接受</small>}</span>
            {m.id===chosen?.id&&<WorkspaceIcon name="check" size={16}/>}
          </button>)}
        </div>
        {loading?<p role="status">正在读取项目成员…</p>:error?<p role="alert">{error} <button type="button" onClick={()=>setRetry(v=>v+1)}>重试</button></p>:
          !matches.length&&<p role="status">没有匹配的项目成员。<button type="button" onClick={invite}>邀请新成员</button></p>}
      </div>}
    </>}
  </div>
}
