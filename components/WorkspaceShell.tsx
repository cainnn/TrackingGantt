'use client'

import { useState, type ReactNode, type MouseEvent } from 'react'
import Link from 'next/link'
import AppLogo from './AppLogo'

import {TEAM_SECTIONS,type TeamSection} from '@/lib/teamWorkspace'
export type DashboardSection='projects'|'users'|'portfolios'|'teams'|TeamSection
export type WorkspaceSection=DashboardSection|'gantt'
const icons:Record<TeamSection,string>={mine:'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',time:'M12 8v5l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',reports:'M5 3h10l4 4v14H5zM9 17v-4m4 4v-7',load:'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',message:'M3 4h18v13H9l-5 4v-4H3z',file:'M8 13l7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9'}


/** Shared navigation shell. Navigation stays separate from plan state and saving. */
export default function WorkspaceShell({ children, section, username, administrator, teamName, createLink, onSectionChange, onCreate, onLeave, onLogout }: {
  children: ReactNode
  section: WorkspaceSection
  username: string
  teamName?: string
  createLink?: boolean
  administrator?: boolean
  onSectionChange?: (section: DashboardSection) => void
  onCreate?: () => void
  onLeave?: (event: MouseEvent<HTMLAnchorElement>) => void
  onLogout?: () => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  return <div className={`workspace-shell ${collapsed ? 'is-collapsed' : ''}`}>
    <aside className="workspace-sidebar" aria-label="工作区导航">
      <div className="workspace-brand"><AppLogo showText={!collapsed} /><button type="button" className="sidebar-toggle" aria-label={collapsed ? '展开导航' : '收起导航'} aria-expanded={!collapsed} onClick={() => setCollapsed(v => !v)}>{collapsed ? '›' : '‹'}</button></div>
      <Link className="workspace-team" href="/dashboard?view=teams" onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('teams')}:onLeave} title="切换或管理团队"><span className="workspace-avatar">{(teamName||username).slice(0,1).toUpperCase()}</span><span className="sidebar-label"><strong>{teamName||'My Team'} ⌄</strong><small>{username}</small></span></Link>
      {onCreate?<button type="button" className="workspace-create" onClick={onCreate} title="新建项目"><span>＋</span><span className="sidebar-label">创建新项目</span></button>:createLink&&<Link href="/dashboard?create=1" onClick={onLeave} className="workspace-create" title="新建项目">＋ <span className="sidebar-label">创建新项目</span></Link>}
      <nav className="workspace-navigation">
        {onSectionChange ? <button type="button" aria-current={section === 'projects' ? 'page' : undefined} onClick={() => onSectionChange('projects')} title="所有项目"><NavIcon /><span className="sidebar-label">所有项目</span></button>
          : <Link href="/dashboard" onClick={onLeave} title="返回项目列表"><NavIcon /><span className="sidebar-label">所有项目</span></Link>}
        {onSectionChange ? <button type="button" aria-current={section === 'portfolios' ? 'page' : undefined} onClick={() => onSectionChange('portfolios')} title="项目组合"><NavIcon /><span className="sidebar-label">项目组合</span></button> : <Link href="/dashboard?view=portfolios" onClick={onLeave} title="项目组合"><NavIcon /><span className="sidebar-label">项目组合</span></Link>}
        {(Object.entries(TEAM_SECTIONS) as [TeamSection,string][]).map(([key,title])=><Link key={key} className={key==='message'?'workspace-nav-divider':undefined} href={'/dashboard?view='+key}
          aria-current={section===key?'page':undefined} title={title} onClick={onSectionChange?e=>{e.preventDefault();onSectionChange(key)}:onLeave}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[key]}/></svg>
          <span className="sidebar-label">{title}</span></Link>)}
        {administrator && <Link href="/dashboard?view=users" aria-current={section === 'users' ? 'page' : undefined} onClick={onSectionChange?e=>{e.preventDefault();onSectionChange('users')}:onLeave} title="超级管理中心"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg><span className="sidebar-label">超级管理中心</span></Link>}
      </nav>
      <div className="workspace-sidebar-footer">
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
