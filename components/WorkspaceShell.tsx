'use client'

import { useEffect, useState, type ReactNode, type MouseEvent } from 'react'
import Link from 'next/link'
import {teamRequest} from '@/lib/client/teamRequest'
import {PROJECT_HEALTH,type ProjectHealth} from '@/lib/projectWorkspace'
import AppLogo from './AppLogo'

import {TEAM_SECTIONS,type TeamSection} from '@/lib/teamWorkspace'
export type DashboardSection='projects'|'users'|'portfolios'|'teams'|TeamSection
export type WorkspaceSection=DashboardSection|'gantt'
const icons:Record<TeamSection,string>={mine:'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',time:'M12 8v5l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',reports:'M5 3h10l4 4v14H5zM9 17v-4m4 4v-7',load:'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',message:'M3 4h18v13H9l-5 4v-4H3z',file:'M8 13l7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9'}


/** Shared navigation shell. Navigation stays separate from plan state and saving. */
export default function WorkspaceShell({ children, section, username, administrator, teamName, projectTeam, projectFullscreen, createLink, onSectionChange, onCreate, onLeave, onLogout }: {
  children: ReactNode
  section: WorkspaceSection
  username: string
  projectTeam?: {name:string;open:()=>void}
  projectFullscreen?: boolean
  teamName?: string
  createLink?: boolean
  administrator?: boolean
  onSectionChange?: (section: DashboardSection) => void
  onCreate?: () => void
  onLeave?: (event: MouseEvent<HTMLAnchorElement>) => void
  onLogout?: () => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const [mobile,setMobile]=useState(false),[directory,setDirectory]=useState(false)
  const [unread,setUnread]=useState(false)
  useEffect(()=>{
    let current=true
    const check=()=>{teamRequest<{unread:boolean}>('/api/workspace/discussions?badge=1').then(v=>current&&setUnread(v.unread)).catch(()=>{})}
    check();const timer=setInterval(check,30000);window.addEventListener('discussion-read',check)
    return()=>{current=false;clearInterval(timer);window.removeEventListener('discussion-read',check)}
  },[teamName,username,section])
  const [query,setQuery]=useState(''),[health,setHealth]=useState('')
  const [items,setItems]=useState<{id:string;name:string;health_status:ProjectHealth}[]>([]),[error,setError]=useState('')
  useEffect(()=>{setMobile(false);setDirectory(false)},[section,teamName])
  useEffect(()=>{
    if(!directory)return
    let current=true
    setItems([]);setError('')
    teamRequest<typeof items>('/api/projects?fields=menu').then(v=>current&&setItems(v)).catch(e=>current&&setError(e.message))
    return()=>{current=false}
  },[directory,teamName])
  useEffect(()=>{
    const close=(e:KeyboardEvent)=>{if(e.key==='Escape'){setMobile(false);setDirectory(false)}}
    window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close)
  },[])
  return <div data-project-fullscreen={projectFullscreen || undefined}
    className={`workspace-shell ${projectTeam?'project-shell':''} ${mobile?'nav-open':''} ${collapsed ? 'is-collapsed' : ''}`}>
    <button className="mobile-workspace-toggle" onClick={()=>{setMobile(!mobile);setCollapsed(false)}} aria-expanded={mobile} aria-label="工作区导航">☰</button>
    {mobile&&<button className="workspace-scrim" aria-label="关闭菜单" onClick={()=>setMobile(false)}/>}
    <aside className="workspace-sidebar" aria-label="工作区导航">
      <div className="workspace-brand"><AppLogo showText={!collapsed} /><button type="button" className="sidebar-toggle" aria-label={collapsed ? '展开导航' : '收起导航'} aria-expanded={!collapsed} onClick={() => setCollapsed(v => !v)}>{collapsed ? '›' : '‹'}</button></div>
      {projectTeam?<button type="button" className="workspace-team" aria-label="My Team · 当前项目成员" title="查看当前项目成员" onClick={()=>{projectTeam.open();setMobile(false)}}>
        <span className="workspace-avatar" aria-hidden="true">{projectTeam.name.slice(0,1)}</span>
        <span className="sidebar-label"><strong>My Team</strong><small>{projectTeam.name}</small></span>
      </button>:<Link className="workspace-team" href="/dashboard?view=teams" onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('teams')}:onLeave} title="工作区设置">
        <span className="workspace-avatar">{username.slice(0,1).toUpperCase()}</span><span className="sidebar-label"><strong>{teamName&&teamName!=='My Team'?teamName:'我的工作区'} ⌄</strong><small>{username}</small></span>
      </Link>}
      {onCreate?<button type="button" className="workspace-create" onClick={onCreate} title="新建项目"><span>＋</span><span className="sidebar-label">创建新项目</span></button>:createLink&&<Link href="/dashboard?create=1" onClick={onLeave} className="workspace-create" title="新建项目">＋ <span className="sidebar-label">创建新项目</span></Link>}
      <nav className="workspace-navigation">
        <div className="directory-control">        {onSectionChange ? <button type="button" aria-current={section === 'projects' ? 'page' : undefined} onClick={() => onSectionChange('projects')} title="所有项目"><NavIcon /><span className="sidebar-label">所有项目</span></button>
          : <Link href="/dashboard" onClick={onLeave} title="返回项目列表"><NavIcon /><span className="sidebar-label">所有项目</span></Link>}
          <button aria-expanded={directory} aria-label="展开项目目录" title="展开项目目录" onClick={()=>{setDirectory(!directory);setCollapsed(false)}}>{directory?'⌄':'›'}</button>
        </div>
        {directory&&<div className="project-directory"><input type="search" value={query} aria-label="搜索项目目录" placeholder="搜索项目" onChange={e=>setQuery(e.target.value)}/>
          <select aria-label="目录项目状态" value={health} onChange={e=>setHealth(e.target.value)}><option value="">全部状态</option>{Object.entries(PROJECT_HEALTH).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select>
          {error&&<p role="alert">{error}</p>}{items.filter(p=>p.name.toLowerCase().includes(query.toLowerCase())&&(!health||p.health_status===health)).map(p=><Link key={p.id} href={'/projects/'+p.id} onClick={onLeave}>{p.name}</Link>)}</div>}
        {onSectionChange ? <button type="button" aria-current={section === 'portfolios' ? 'page' : undefined} onClick={() => onSectionChange('portfolios')} title="项目组合"><NavIcon /><span className="sidebar-label">项目组合</span></button> : <Link href="/dashboard?view=portfolios" onClick={onLeave} title="项目组合"><NavIcon /><span className="sidebar-label">项目组合</span></Link>}
        {(Object.entries(TEAM_SECTIONS) as [TeamSection,string][]).map(([key,title])=><Link key={key} className={key==='message'?'workspace-nav-divider':undefined} href={'/dashboard?view='+key}
          aria-current={section===key?'page':undefined} title={title} onClick={onSectionChange?e=>{e.preventDefault();onSectionChange(key)}:onLeave}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[key]}/></svg>
          <span className="sidebar-label">{title}</span>{key==='message'&&unread&&<i className="unread-dot" aria-label="有未读评论"/>}</Link>)}
        {administrator && <Link href="/dashboard?view=users" aria-current={section === 'users' ? 'page' : undefined} onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('users')}:onLeave} title="超级管理中心"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg><span className="sidebar-label">超级管理中心</span></Link>}
      </nav>
      <div className="workspace-sidebar-footer">
        <Link className="workspace-logout" href="/dashboard?view=teams" onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('teams')}:onLeave} title="账户设置 · 团队与资源"><span aria-hidden="true">⚙</span><span className="sidebar-label">账户设置</span></Link>
        <div className="sidebar-label workspace-note"><strong>按状态日期跟踪进度</strong><p>在同一时间截面查看任务、进度与计划偏差。</p></div>
        {onLogout && <button type="button" className="workspace-logout" onClick={onLogout} title="退出登录"><span>↪</span><span className="sidebar-label">退出登录</span></button>}
      </div>
    </aside>
    <main className="workspace-main">{children}</main>
  </div>
}

function NavIcon({ chart = false }: { chart?: boolean }) {
  return <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{chart ? <><path d="M4 4v16h17M8 7h8M11 12h9M8 17h5" /></> : <path d="M3 7V5h7l2 2h9v13H3z" />}</svg>
}
