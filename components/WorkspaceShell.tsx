'use client'

import { useEffect, useState, type ReactNode, type MouseEvent } from 'react'
import Link from 'next/link'
import {watchProjectVisibility} from '@/lib/client/useVisibleProjects'
import {teamRequest} from '@/lib/client/teamRequest'
import {PROJECT_HEALTH,type ProjectHealth} from '@/lib/projectWorkspace'
import WorkspaceIcon from './WorkspaceIcon'
import WorkspaceFinder from './WorkspaceFinder'
import {useAppSelector} from '@/store/hooks'
import {PLAN_NAMES} from '@/lib/subscription'
import SubscriptionSync from './Subscription/SubscriptionSync'
import AppLogo from './AppLogo'

import {TEAM_SECTIONS,type TeamSection} from '@/lib/teamWorkspace'
export type DashboardSection='projects'|'users'|'portfolios'|'teams'|'subscription'|TeamSection
export type WorkspaceSection=DashboardSection|'gantt'

/** Shared navigation shell. Navigation stays separate from plan state and saving. */
export default function WorkspaceShell({ children, section, username, administrator, teamName, projectTeam, projectFullscreen, createLink, onSectionChange: navigate, onCreate, onLeave, onLogout }: {
  children: ReactNode
  section: WorkspaceSection
  username: string
  projectTeam?: {name:string;open:()=>void;current?:{id:string;locate:(id:string)=>boolean}}
  projectFullscreen?: boolean
  teamName?: string
  createLink?: boolean
  administrator?: boolean
  onSectionChange?: (section: DashboardSection) => void
  onCreate?: () => void
  onLeave?: (event: MouseEvent<HTMLAnchorElement>) => void
  onLogout?: () => void
}) {
  const subscription=useAppSelector(s=>s.auth.user?.subscription)
  const viewer=useAppSelector(s=>s.auth.user?.viewProjectId)
  const [finder,setFinder]=useState<'search'|'notices'|null>(null)
  const canFind=!viewer&&!subscription?.expired && (!projectTeam || !!projectTeam.current)
  const [collapsed, setCollapsed] = useState(false)
  const [mobile,setMobile]=useState(false),[directory,setDirectory]=useState(false)
  // Selecting the current section doesn't change the route, but still dismisses its drawer.
  const onSectionChange = navigate && ((target: DashboardSection) => {
    setMobile(false)
    setDirectory(false)
    navigate(target)
  })
  const [unread,setUnread]=useState(false)
  const [assignments,setAssignments]=useState(0)
  useEffect(()=>{
    let current=true
    if(subscription?.expired||viewer)return
    const check=()=>{teamRequest<{unread:boolean;assignments?:number}>('/api/workspace/discussions?badge=1').then(v=>{if(current){setUnread(v.unread);setAssignments(v.assignments??0)}}).catch(()=>{})}
    check();const timer=setInterval(check,30000);window.addEventListener('discussion-read',check)
    return()=>{current=false;clearInterval(timer);window.removeEventListener('discussion-read',check)}
  },[teamName,username,section,subscription?.expired,viewer])
  const [query,setQuery]=useState(''),[health,setHealth]=useState('')
  const [items,setItems]=useState<{id:string;name:string;health_status:ProjectHealth}[]>([]),[error,setError]=useState('')
  useEffect(()=>{setMobile(false);setDirectory(false)},[section,teamName])
  useEffect(()=>{
    setItems([]);setError('')
    if(!directory||subscription?.expired)return
    const controller=new AbortController()
    const {signal}=controller
    let loading=false
    const update=async()=>{
      if(loading)return
      loading=true
      try {
        const rows=await teamRequest<typeof items>('/api/projects?fields=menu',{signal,cache:'no-store'})
        if(!signal.aborted){setItems(rows);setError('')}
      } catch {
        if(!signal.aborted){setItems([]);setError('项目目录暂时不可用')}
      } finally {loading=false}
    }
    void update()
    const stop=watchProjectVisibility(update)
    return()=>{controller.abort();stop()}
  },[directory,teamName,subscription?.expired])
  useEffect(()=>{
    const close=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||document.querySelector('dialog[open]'))return
      if(e.key==='Escape'){setMobile(false);setDirectory(false)}
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='k'&&canFind&&!projectFullscreen
        && !document.querySelector('[role="dialog"],[aria-modal="true"]')
        && !(e.target instanceof Element && e.target.closest('input,select,textarea,[contenteditable=true]'))){
        e.preventDefault();setFinder('search')
      }
    }
    window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close)
  },[canFind,projectFullscreen])
  if(viewer)return <div data-project-fullscreen={projectFullscreen||undefined}
    className={'workspace-shell viewer-shell'+(projectTeam?' project-shell':'')}>
    <div className="viewer-bar">
      <Link href="/dashboard" aria-label="项目概览"><AppLogo/></Link>
      <span><WorkspaceIcon name="eye" size={15}/>项目查看账号</span>
      <strong title={username}>{username}</strong>
      <button type="button" onClick={async()=>{
        await fetch('/api/auth/logout',{method:'POST'}).catch(()=>null)
        window.location.replace('/login')
      }}><WorkspaceIcon name="logout" size={16}/>退出登录</button>
    </div>
    <main className="workspace-main">{children}</main>
    <SubscriptionSync project={section==='gantt'}/>
  </div>
  return <div data-project-fullscreen={projectFullscreen || undefined}
    className={`workspace-shell ${projectTeam?'project-shell':''} ${mobile?'nav-open':''} ${collapsed ? 'is-collapsed' : ''}`}>
    <button className="mobile-workspace-toggle" onClick={()=>{setMobile(!mobile);setCollapsed(false)}} aria-expanded={mobile} aria-label="工作区导航"><WorkspaceIcon name="menu" size={20} /></button>
    {mobile&&<button className="workspace-scrim" aria-label="关闭菜单" onClick={()=>setMobile(false)}/>}
    <aside className="workspace-sidebar" aria-label="工作区导航">
      <div className="workspace-brand"><AppLogo showText={!collapsed} /><button type="button" className="sidebar-toggle" aria-label={collapsed ? '展开导航' : '收起导航'} aria-expanded={!collapsed} onClick={() => mobile ? setMobile(false) : setCollapsed(v => !v)}><WorkspaceIcon name={collapsed ? "expand" : "collapse"} size={17} /></button></div>
      {projectTeam?<button type="button" className="workspace-team" aria-label={(teamName||'My Team')+' · 当前项目成员'} title="查看当前项目成员" onClick={()=>{projectTeam.open();setMobile(false)}}>
        <span className="workspace-avatar" aria-hidden="true">{projectTeam.name.slice(0,1)}</span>
        <span className="sidebar-label"><strong>{teamName||'My Team'}</strong><small>{projectTeam.name}</small></span>
      </button>:<Link className="workspace-team" href="/dashboard?view=teams" onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('teams')}:onLeave} title="工作区设置">
        <span className="workspace-avatar">{username.slice(0,1).toUpperCase()}</span><span className="sidebar-label"><strong>{teamName&&teamName!=='My Team'?teamName:'我的工作区'}</strong><small>{username}</small></span><WorkspaceIcon name="down" size={14} />
      </Link>}
      {onCreate?<button type="button" className="workspace-create" onClick={()=>{setMobile(false);onCreate()}} title="新建项目"><WorkspaceIcon name="plus" /><span className="sidebar-label">创建新项目</span></button>:createLink&&<Link href="/dashboard?create=1" onClick={onLeave} className="workspace-create" title="新建项目"><WorkspaceIcon name="plus" /><span className="sidebar-label">创建新项目</span></Link>}
      <nav className="workspace-navigation">
        <div className="directory-control" data-active={section === "projects" || section === "gantt"}>
          {onSectionChange ? <button type="button" aria-current={section === 'projects' ? 'page' : undefined} onClick={() => onSectionChange('projects')} title="所有项目"><WorkspaceIcon name="folder" /><span className="sidebar-label">所有项目</span></button>
          : <Link href="/dashboard" onClick={onLeave} title="返回项目列表"><WorkspaceIcon name="folder" /><span className="sidebar-label">所有项目</span></Link>}
          <button aria-expanded={directory} disabled={subscription?.expired} aria-label="展开项目目录" title="展开项目目录" onClick={()=>{setDirectory(!directory);setCollapsed(false)}}><WorkspaceIcon name={directory ? "down" : "right"} size={15} /></button>
        </div>
        {directory&&!subscription?.expired&&<div className="project-directory"><input type="search" value={query} aria-label="搜索项目目录" placeholder="搜索项目" onChange={e=>setQuery(e.target.value)}/>
          <select aria-label="目录项目状态" value={health} onChange={e=>setHealth(e.target.value)}><option value="">全部状态</option>{Object.entries(PROJECT_HEALTH).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select>
          {error&&<p role="alert">{error}</p>}{items.filter(p=>p.name.toLowerCase().includes(query.toLowerCase())&&(!health||p.health_status===health)).map(p=><Link key={p.id} href={'/projects/'+p.id} onClick={onLeave}>{p.name}</Link>)}</div>}
        {onSectionChange ? <button type="button" aria-current={section === 'portfolios' ? 'page' : undefined} onClick={() => onSectionChange('portfolios')} title="项目组合"><WorkspaceIcon name="portfolios" /><span className="sidebar-label">项目组合</span></button> : <Link href="/dashboard?view=portfolios" onClick={onLeave} title="项目组合"><WorkspaceIcon name="portfolios" /><span className="sidebar-label">项目组合</span></Link>}
        {(Object.entries(TEAM_SECTIONS) as [TeamSection,string][]).map(([key,title])=><Link key={key} className={key==='message'?'workspace-nav-divider':undefined} href={'/dashboard?view='+key}
          aria-current={section===key?'page':undefined} title={title} onClick={onSectionChange?e=>{e.preventDefault();onSectionChange(key)}:onLeave}>
          <WorkspaceIcon name={key} />
          <span className="sidebar-label">{title}</span>{key==='mine'&&assignments>0&&<span className="assignment-count" aria-label={assignments+' 条新任务分配'}>{assignments>99?'99+':assignments}</span>}{key==='message'&&unread&&<i className="unread-dot" aria-label="有未读评论"/>}</Link>)}
        {administrator && <Link href="/dashboard?view=users" aria-current={section === 'users' ? 'page' : undefined} onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('users')}:onLeave} title="超级管理中心"><WorkspaceIcon name="admin" /><span className="sidebar-label">超级管理中心</span></Link>}
      </nav>
      <div className="workspace-sidebar-footer">
        {subscription&&<Link className="sub-link" aria-current={section==='subscription'?'page':undefined}
          data-state={subscription.expired?'expired':subscription.plan} href="/dashboard?view=subscription" title="会员与订阅"
          onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('subscription')}:onLeave}>
          <WorkspaceIcon name="subscription" size={18}/>
          <span className="sidebar-label"><strong>{subscription.expired?'恢复会员':subscription.plan==='trial'?'升级账户':'会员与订阅'}</strong>
            <small>{subscription.expired?'会员已到期':subscription.plan==='trial'?'剩余 '+subscription.daysLeft+' 天 · 全功能':subscription.plan==='legacy'?'长期有效':PLAN_NAMES[subscription.plan]+(subscription.autoRenew?' · 自动续期':' · 剩余 '+subscription.daysLeft+' 天')}</small></span>
        </Link>}
        {canFind&&<>
          <button type="button" className="workspace-logout finder-link" aria-label="通知" title="通知"
            aria-haspopup="dialog" onClick={()=>setFinder('notices')}>
            <WorkspaceIcon name="bell"/><span className="sidebar-label">通知</span>
            {(unread||assignments>0)&&<i className="unread-dot" aria-label="有未读通知"/>}
            <span className="sidebar-label"><WorkspaceIcon name="right" size={15}/></span>
          </button>
          <button type="button" className="workspace-logout finder-link" aria-label="搜索" title="搜索项目和任务 (Ctrl/⌘ + K)"
            aria-haspopup="dialog" onClick={()=>setFinder('search')}>
            <WorkspaceIcon name="search"/><span className="sidebar-label">搜索</span>
            <span className="sidebar-label"><WorkspaceIcon name="right" size={15}/></span>
          </button>
        </>}
        <Link className="workspace-logout" href="/dashboard?view=teams" onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('teams')}:onLeave} title="账户设置 · 团队与资源"><WorkspaceIcon name="settings" /><span className="sidebar-label">账户设置</span></Link>
        {onLogout && <button type="button" className="workspace-logout" onClick={onLogout} title="退出登录"><WorkspaceIcon name="logout" /><span className="sidebar-label">退出登录</span></button>}
      </div>
    </aside>
    {finder&&canFind&&<WorkspaceFinder key={username+'-'+teamName} notices={finder==='notices'}
      close={()=>setFinder(null)} activeProject={projectTeam?.current} onLeave={onLeave}
      onNavigate={()=>{setFinder(null);setDirectory(false);setMobile(false)}}/>}
    <main className="workspace-main">{children}</main>
    <SubscriptionSync project={section==='gantt'}/>
  </div>
}
