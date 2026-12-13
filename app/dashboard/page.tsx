'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { setProjects, addProject, deleteProject } from '@/store/slices/projectSlice'
import ProgressModeSwitch from '@/components/ProgressModeSwitch'
import ProjectCard from '@/components/ProjectCard'
import { logout } from '@/store/slices/authSlice'
import { authFetch } from '@/lib/client/authFetch'
import UserManagement from '@/components/UserManagement'
import PortfolioManager from '@/components/PortfolioManager'
import Teams from '@/components/TeamWorkspace/Teams'
import Discussions from '@/components/TeamWorkspace/Discussions'
import Activity from '@/components/TeamWorkspace/Activity'
import Overview from '@/components/TeamWorkspace/Overview'
import {TEAM_SECTIONS,isTeamSection} from '@/lib/teamWorkspace'
import WorkspaceShell, {type DashboardSection} from '@/components/WorkspaceShell'

const ImportWizard = dynamic(() => import('@/components/ProjectImport/ImportWizard'), {ssr:false})

export default function DashboardPage() {
  const dispatch = useAppDispatch()
  const router = useRouter()
  const { user, token } = useAppSelector(s => s.auth)
  const isViewOnly = user?.role === 'view'
  const isAdministrator = user?.role === 'administrator'
  const { projects } = useAppSelector(s => s.project)
  const [activeTab, setActiveTab] = useState<DashboardSection>('projects')
  function navigate(section:DashboardSection){
    setActiveTab(section)
    window.history.pushState(null,'',section==='projects'?'/dashboard':'/dashboard?view='+section)
  }
  useEffect(()=>{
    const read=()=>{const params=new URLSearchParams(window.location.search),v=params.get('view')
      setActiveTab(isTeamSection(v)||v==='teams'||v==='portfolios'||v==='users'?v:'projects')
      if(params.get('create')==='1')setCreating(true)
    }
    read();window.addEventListener('popstate',read);return()=>window.removeEventListener('popstate',read)
  },[])
  useEffect(()=>{
    if(user && user.role!=='administrator' && activeTab==='users'){
      window.history.replaceState(null,'','/dashboard?view=mine')
      setActiveTab('mine')
    }
  },[user,activeTab])
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('recent')
  const [loadError, setLoadError] = useState('')
  const visibleProjects = projects.filter(p => p.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'zh-CN') : sort === 'progress' ? (b.progress ?? 0) - (a.progress ?? 0) : b.created_at.localeCompare(a.created_at))
  const [importing, setImporting] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newProjectName, setNewProjectName] = useState('')
  const [newGranularity, setNewGranularity] = useState<'day' | 'hour'>('day')
  const [newProgressMode, setNewProgressMode] = useState<'auto'|'manual'>('auto')
  const [useTemplate, setUseTemplate] = useState(false)
  const [copyFrom, setCopyFrom] = useState('')
  const [loading, setLoading] = useState(true)
  const [createLoading, setCreateLoading] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDeleting, setBulkDeleting] = useState(false)

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  const selectAll = () => setSelectedIds(new Set(visibleProjects.map(p => p.id)))
  const invertSelect = () => setSelectedIds(prev => {
    const next = new Set<string>()
    for (const p of visibleProjects) if (!prev.has(p.id)) next.add(p.id)
    return next
  })
  const clearSelect = () => setSelectedIds(new Set())
  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return
    if (!confirm(`确定删除选中的 ${selectedIds.size} 个项目？此操作不可撤销。`)) return
    setBulkDeleting(true)
    try {
      const ids = Array.from(selectedIds)
      const results = await Promise.allSettled(ids.map(id =>
        authFetch(`/api/projects/${id}`, { method: 'DELETE' }).then(r => r.json()).then(d => ({ id, ok: d.ok }))
      ))
      const okIds: string[] = []
      const failed: string[] = []
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value.ok) okIds.push(r.value.id)
        else failed.push(r.status === 'fulfilled' ? r.value.id : '?')
      }
      okIds.forEach(id => dispatch(deleteProject(id)))
      setSelectedIds(new Set())
      if (failed.length > 0) alert(`${failed.length} 个项目删除失败`)
    } finally {
      setBulkDeleting(false)
    }
  }

  useEffect(() => {
    if (!user) {
      router.push('/login')
      return
    }
    let current=true
    setLoading(true);setLoadError('')
    authFetch('/api/projects')
      .then(r => r.json())
      .then(data => {
        if (!current) return
        if (data.ok) dispatch(setProjects(data.value))
        else setLoadError(data.error ?? '项目加载失败，请刷新重试')
      })
      .catch(() => current && setLoadError('无法加载项目，请检查网络后刷新重试'))
      .finally(() => current && setLoading(false))
    return ()=>{current=false}
  }, [user, token, dispatch, router])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreateError(null)
    if (!newProjectName.trim()) return

    setCreateLoading(true)
    try {
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
      // 小时级项目默认从今天早上 09:00 开始；天级仍为日期串
      const startDefault = newGranularity === 'hour' ? `${today}T09:00:00` : today
      const payload: Record<string, string | boolean> = {
        name: newProjectName,
        start_date: startDefault,
        time_granularity: newGranularity,
        progress_mode: newProgressMode,
      }
      if (copyFrom) payload.copy_from = copyFrom
      else if (useTemplate) payload.use_template = true
      const res = await authFetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const text = await res.text()
      const data = (text ? JSON.parse(text) : {}) as { ok?: boolean; value?: unknown; error?: string; code?: number }

      if (!res.ok || !data.ok) {
        if (res.status === 401 || data.code === 401) {
          router.push('/login')
          return
        }
        setCreateError(data.error ?? `创建失败（${res.status}）`)
        return
      }

      dispatch(addProject(data.value as any))
      setNewProjectName('')
      setCopyFrom('')
      setNewGranularity('day')
      setNewProgressMode('auto')
      setUseTemplate(false)
      setCreating(false)
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : '创建失败')
    } finally {
      setCreateLoading(false)
    }
  }

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null)
    dispatch(logout())
    router.push('/login')
  }

  if (!user) return null

  return (
    <WorkspaceShell section={activeTab} username={user.username} administrator={isAdministrator}
      teamName={user.teamName} onSectionChange={navigate} onLogout={handleLogout}
      onCreate={!isAdministrator ? undefined : () => { navigate('projects'); setCreating(true) }}>
      <header className="dashboard-header"><div><div className="project-breadcrumb">我的工作区</div><h1>{isTeamSection(activeTab)?TEAM_SECTIONS[activeTab]:activeTab==='teams'?'账户设置':activeTab === 'users' ? '超级管理中心' : activeTab === 'portfolios' ? '项目组合' : '所有项目'}</h1></div><span className="dashboard-account">{user.username} · {isAdministrator ? '超级管理员' : isViewOnly ? '只读成员' : '项目成员'}</span></header>
      <div className="dashboard-content">
        {activeTab==='teams'?<Teams onEnter={()=>{clearSelect();navigate('mine')}}/>:
         activeTab==='message'?<Discussions key={user.teamId} projects={projects} userId={user.id} readOnly={isViewOnly}/>:activeTab==='time'||activeTab==='file'?<Activity key={user.teamId+activeTab} kind={activeTab} projects={projects} readOnly={isViewOnly}/>:
         activeTab==='load'||activeTab==='mine'||activeTab==='reports'?<Overview key={user.teamId+activeTab} view={activeTab} projects={projects}/>:
         activeTab === 'portfolios' ? <PortfolioManager projects={projects} readOnly={isViewOnly} /> : activeTab === 'users' && isAdministrator ? (
          <UserManagement key={user.teamId} teamId={user.teamId!} teamName={user.teamName || ''} projects={projects.length} onProjects={()=>navigate('projects')} />
        ) : (
        <>
        {isAdministrator && importing && <ImportWizard onClose={()=>setImporting(false)} onCreated={project=>{
          dispatch(addProject(project)); setCreating(false); router.push(`/projects/${project.id}`)
        }}/>}
        <div className="flex flex-wrap gap-3 items-center justify-between mb-6">
          <div><h2 className="text-lg font-semibold text-gray-800">{isAdministrator ? '全部项目' : '我的项目'} <span className="project-count">{projects.length}</span></h2><p className="mt-1 text-sm text-gray-500">查看项目计划、进度和完成时间。</p></div>
          {isAdministrator && (
          <div className="flex gap-2">
          <button type="button" className="px-4 py-2 text-sm text-blue-700 bg-white rounded border border-blue-300 hover:bg-blue-50" onClick={()=>setImporting(true)}>导入项目</button>
          <button
            onClick={() => setCreating(true)}
            className="px-4 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-700"
          >
            + 新建项目
          </button></div>
          )}
        </div>

        {creating && isAdministrator && (
          <form onSubmit={handleCreate} className="mb-6 p-4 bg-white rounded-lg border border-gray-200 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2"><strong className="text-sm">创建新项目</strong>
              <button type="button" className="text-sm text-blue-700 hover:underline" onClick={()=>setImporting(true)}>从文件导入</button>
            </div>
            <div className="flex gap-2">
              <input
                autoFocus
                type="text"
                placeholder="项目名称"
                value={newProjectName}
                onChange={e => setNewProjectName(e.target.value)}
                className="flex-1 border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-600 flex-none">复制自：</label>
              <select
                value={copyFrom}
                onChange={e => setCopyFrom(e.target.value)}
                className="flex-1 border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">不复制（空项目）</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div>
              <ProgressModeSwitch context="create" value={newProgressMode} onChange={setNewProgressMode} />
              <p className="mt-1 text-xs text-gray-500" aria-live="polite">{newProgressMode === 'auto'
                ? '按状态日期自动计算进度，到期未完成的任务可填写剩余工期。'
                : '手工填报实际进度，任务状态与完成比例同步。日期到期不会自动完成。'}</p>
            </div>
            {copyFrom && (
              <p className="text-xs text-gray-500">将复制选中项目的所有任务和依赖关系到新项目（精度跟随源项目）</p>
            )}
            {!copyFrom && (
              <div className="flex items-center gap-3">
                <label className="text-sm text-gray-600 flex-none">时间精度：</label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-sm">
                  <input
                    type="radio"
                    name="granularity"
                    value="day"
                    checked={newGranularity === 'day'}
                    onChange={() => setNewGranularity('day')}
                    className="accent-blue-500"
                  />
                  <span>天级（YYYY-MM-DD，日历日）</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-sm">
                  <input
                    type="radio"
                    name="granularity"
                    value="hour"
                    checked={newGranularity === 'hour'}
                    onChange={() => setNewGranularity('hour')}
                    className="accent-blue-500"
                  />
                  <span>小时级（整点排期，按 1 小时吸附）</span>
                </label>
              </div>
            )}
            {!copyFrom && (
              <p className="text-xs text-gray-400">创建后不可更改。短期项目建议小时级；长期排期建议天级。</p>
            )}
            {!copyFrom && (
              <div className="flex items-center gap-3">
                <label className="text-sm text-gray-600 flex-none">初始内容：</label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-sm">
                  <input
                    type="radio"
                    name="template"
                    value="empty"
                    checked={!useTemplate}
                    onChange={() => setUseTemplate(false)}
                    className="accent-blue-500"
                  />
                  <span>空项目</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-sm">
                  <input
                    type="radio"
                    name="template"
                    value="template"
                    checked={useTemplate}
                    onChange={() => setUseTemplate(true)}
                    className="accent-blue-500"
                  />
                  <span>
                    默认模板（10 个任务，{newGranularity === 'hour' ? '每个 1 小时' : '每个 1 天'}，FS 链式依赖）
                  </span>
                </label>
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={createLoading}
                className="px-4 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-700"
              >
                {createLoading ? '创建中...' : '创建'}
              </button>
              <button
                type="button"
                onClick={() => { setCreating(false); setCopyFrom('') }}
                className="px-4 py-2 bg-gray-200 text-gray-700 text-sm rounded hover:bg-gray-300"
              >
                取消
              </button>
            </div>
          </form>
        )}

        {creating && createError && (
          <div className="mb-6 bg-red-50 text-red-700 p-3 rounded text-sm">{createError}</div>
        )}

        <div className="project-list-controls"><input aria-label="搜索项目" type="search" placeholder="搜索项目名称…" value={search} onChange={e => { setSearch(e.target.value); clearSelect() }} /><select aria-label="项目排序" value={sort} onChange={e => setSort(e.target.value)}><option value="recent">最近创建</option><option value="name">项目名称</option><option value="progress">进度从高到低</option></select><span>{visibleProjects.length} 个项目</span></div>
        {loadError && <p role="alert" className="mb-4 text-sm text-red-600">{loadError}</p>}
        {loading ? (
          <div className="text-center text-gray-500 py-12">加载中...</div>
        ) : visibleProjects.length === 0 ? (
          <div className="text-center text-gray-500 py-12">
            {search ? '没有匹配的项目，请调整搜索条件。' : !isAdministrator ? '暂无可访问的项目，请联系管理员关联。' : '暂无项目，点击「新建项目」开始'}
          </div>
        ) : (
          <>
            {isAdministrator && (
              <div className="mb-3 flex items-center gap-2 text-sm">
                <button
                  onClick={selectAll}
                  className="px-3 py-1.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-100"
                >全选当前结果</button>
                <button
                  onClick={invertSelect}
                  className="px-3 py-1.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-100"
                >反选</button>
                <button
                  onClick={clearSelect}
                  disabled={selectedIds.size === 0}
                  className="px-3 py-1.5 border border-gray-300 rounded text-gray-700 hover:bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
                >清空</button>
                <button
                  onClick={handleBulkDelete}
                  disabled={selectedIds.size === 0 || bulkDeleting}
                  className="px-3 py-1.5 border border-red-300 rounded text-red-700 bg-red-50 hover:bg-red-100 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {bulkDeleting ? '删除中...' : `批量删除 (${selectedIds.size})`}
                </button>
                <span className="text-xs text-gray-500 ml-auto">
                  已选 {selectedIds.size} / {projects.length}
                </span>
              </div>
            )}
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {visibleProjects.map(p => (
                <ProjectCard
                  key={p.id}
                  project={p}
                  readOnly={isViewOnly}
                  canManage={isAdministrator}
                  selected={selectedIds.has(p.id)}
                  onToggleSelect={() => toggleSelect(p.id)}
                />
              ))}
            </div>
          </>
        )}
        </>
        )}
      </div>
    </WorkspaceShell>
  )
}
