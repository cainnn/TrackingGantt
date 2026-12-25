'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { useVisibleProjects } from '@/lib/client/useVisibleProjects'
import { addProject } from '@/store/slices/projectSlice'
import ProgressModeSwitch from '@/components/ProgressModeSwitch'
import ProjectGallery from '@/components/ProjectGallery'
import ProjectCard from '@/components/ProjectCard'
import ArchivedProjects from '@/components/ArchivedProjects'
import ProjectTemplateDetails from '@/components/ProjectTemplateDetails'
import type { TemplateSummary } from '@/lib/projectTemplates'
import { teamRequest } from '@/lib/client/teamRequest'
import WorkspaceIcon from '@/components/WorkspaceIcon'
import { logout } from '@/store/slices/authSlice'
import { authFetch } from '@/lib/client/authFetch'
import UserManagement from '@/components/UserManagement'
import PortfolioManager from '@/components/PortfolioManager'
import Teams from '@/components/TeamWorkspace/Teams'
import Discussions from '@/components/TeamWorkspace/Discussions'
import Activity from '@/components/TeamWorkspace/Activity'
import Overview from '@/components/TeamWorkspace/Overview'
import {includesBenefit,MIN_PLAN,PLAN_NAMES,FEATURE_NAMES,type Benefit} from '@/lib/subscription'
import {TEAM_SECTIONS,isTeamSection} from '@/lib/teamWorkspace'
import WorkspaceShell, {type DashboardSection} from '@/components/WorkspaceShell'

const Membership = dynamic(()=>import('@/components/Subscription/Membership'),{ssr:false})
const requiredPlan:Partial<Record<DashboardSection,Benefit>>={portfolios:'portfolio',time:'time',load:'workload',reports:'reports'}
const ImportWizard = dynamic(() => import('@/components/ProjectImport/ImportWizard'), {ssr:false})

export default function DashboardPage() {
  const dispatch = useAppDispatch()
  const router = useRouter()
  const { user, token } = useAppSelector(s => s.auth)
  const sub=user?.subscription
  const templatesAllowed=!!sub && !sub.expired && includesBenefit(sub.plan,'templates')
  const isViewOnly = user?.role === 'view'
  const isAdministrator = user?.role === 'administrator'
  const { projects } = useAppSelector(s => s.project)
  const [activeTab, setActiveTab] = useState<DashboardSection>('projects')
  const [unavailable,setUnavailable]=useState(false)
  const [archived, setArchived] = useState(false)
  const [refresh, setRefresh] = useState(0)
  function navigate(section:DashboardSection){
    setArchived(false)
    setUnavailable(false)
    setActiveTab(section)
    window.dispatchEvent(new Event('project-scope-check'))
    window.history.pushState(null,'',section==='projects'?'/dashboard':'/dashboard?view='+section)
  }
  useEffect(()=>{
    const read=()=>{const params=new URLSearchParams(window.location.search),v=params.get('view')
      setActiveTab(isTeamSection(v)||v==='subscription'||v==='teams'||v==='portfolios'||v==='users'?v:'projects')
      setArchived(params.get('archived') === '1')
      setUnavailable(params.get('access')==='unavailable')
      const create = params.get('create') === '1'
      setCreating(create)
      setSource(create && params.get('template') ? 'template:' + params.get('template') : '')
      setTemplateStart('')
    }
    read();window.addEventListener('popstate',read);return()=>window.removeEventListener('popstate',read)
  },[])
  useEffect(()=>{
    if(user && user.role!=='administrator' && activeTab==='users'){
      window.history.replaceState(null,'','/dashboard')
      setActiveTab('projects')
    }
  },[user,activeTab])
  const {loading,error:loadError,generation}=useVisibleProjects(refresh)
  const [importing, setImporting] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newProjectName, setNewProjectName] = useState('')
  const [newGranularity, setNewGranularity] = useState<'day' | 'hour'>('day')
  const [newProgressMode, setNewProgressMode] = useState<'auto'|'manual'>('auto')
  const [useTemplate, setUseTemplate] = useState(false)
  const [source, setSource] = useState('')
  const [templates, setTemplates] = useState<TemplateSummary[]>([])
  const [templateStart, setTemplateStart] = useState('')
  const [templateDateValid, setTemplateDateValid] = useState(true)
  const [templateError, setTemplateError] = useState('')
  const [templateLoading, setTemplateLoading] = useState(false)
  const [templateRefresh, setTemplateRefresh] = useState(0)
  const templateId = source.startsWith('template:') ? source.slice(9) : ''
  const template = templates.find(t => t.id === templateId)
  const copyFrom = templateId ? '' : source
  const showingArchive = activeTab === 'projects' && isAdministrator && archived
  const [createLoading, setCreateLoading] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  useEffect(() => {
    if (!creating || !isAdministrator || !templatesAllowed) return
    const controller = new AbortController()
    setTemplates([]); setTemplateError(''); setTemplateLoading(true)
    teamRequest<TemplateSummary[]>('/api/project-templates', { cache: 'no-store', signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setTemplates(value) })
      .catch(e => { if (!controller.signal.aborted) setTemplateError(e.message) })
      .finally(() => { if (!controller.signal.aborted) setTemplateLoading(false) })
    return () => controller.abort()
  }, [creating, isAdministrator, token, templateRefresh,templatesAllowed])
  useEffect(() => {
    if (template) setNewProgressMode(template.progressMode)
    setTemplateStart(template?.startDate ?? '')
    setTemplateDateValid(true)
  }, [template])

  function resetSource() {
    setSource(''); setTemplateStart(''); setCreateError(null)
    if (new URLSearchParams(location.search).has('create')) window.history.replaceState(null, '', '/dashboard')
  }

  useEffect(() => {
    if (!user) router.replace('/login')
  }, [user, router])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setCreateError(null)
    if (!newProjectName.trim() || createLoading || (templateId && (!template || !templateDateValid))) return

    setCreateLoading(true)
    try {
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
      // 小时级项目默认从今天早上 09:00 开始；天级仍为日期串
      const startDefault = newGranularity === 'hour' ? `${today}T09:00:00` : today
      const payload: Record<string, string | boolean> = {
        name: newProjectName.trim(),
        start_date: startDefault,
        time_granularity: newGranularity,
        progress_mode: newProgressMode,
      }
      if (copyFrom) {
        payload.copy_from = copyFrom
        delete payload.time_granularity
      }
      else if (useTemplate) payload.use_template = true
      const res = await authFetch(template ? '/api/project-templates/' + template.id : '/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(template ? { name: newProjectName.trim(), startDate: templateStart || null, progressMode: newProgressMode } : payload),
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
      resetSource()
      setNewGranularity('day')
      setNewProgressMode('auto')
      setUseTemplate(false)
      setCreating(false)
      if (template) router.push('/projects/' + (data.value as { id: string }).id)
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
  if(user.viewProjectId){
    const bound=projects.find(p=>p.id===user.viewProjectId)
    return <WorkspaceShell section="projects" username={user.username}>
      <div className="viewer-overview">
        <h1>项目概览</h1>
        {sub?.expired?<p role="alert">项目所在工作区的会员已到期，请联系管理员。</p>:
          loading?<p role="status">正在读取项目…</p>:loadError||!bound?<p role="alert">{loadError||'项目暂时不可用，请联系项目管理员。'}</p>:
          <ProjectCard project={bound} readOnly/>}
      </div>
    </WorkspaceShell>
  }
  const needed=requiredPlan[activeTab]
  const membership=activeTab==='subscription'||(sub?.expired&&activeTab!=='teams')

  return (
    <WorkspaceShell key={user.id+'-'+user.teamId+'-'+generation} section={activeTab} username={user.displayName||user.username} administrator={isAdministrator}
      teamName={user.teamName} onSectionChange={navigate} onLogout={handleLogout}
      onCreate={!isAdministrator || sub?.expired ? undefined : () => { navigate('projects'); setCreating(true) }}>
      <header className="dashboard-header">
        <div className="dashboard-title">
          <span>我的工作区</span><WorkspaceIcon name="right" size={15} />
          <h1>{membership?'会员与订阅':isTeamSection(activeTab) ? TEAM_SECTIONS[activeTab] : activeTab === 'teams' ? '账户设置'
            : activeTab === 'users' ? '超级管理中心' : activeTab === 'portfolios' ? '项目组合' : showingArchive ? '已归档项目' : '所有项目'}</h1>
        </div>
        <div className="dashboard-account">
          <span>{user.displayName||user.username}</span>
          <strong>{isAdministrator ? '超级管理员' : isViewOnly ? '只读成员' : user.teamRole==='owner'?'工作区所有者':user.teamRole==='manager'?'团队管理员':'工作区成员'}</strong>
        </div>
      </header>
      <div className="dashboard-content">
        {membership?<Membership key={user.teamId} team={user.teamId!} openTeams={()=>navigate('teams')}/>:
        needed&&sub&&!includesBenefit(sub.plan,needed)?<section className="sub-locked">
          <WorkspaceIcon name="lock" size={26}/><h2>{FEATURE_NAMES[needed]}</h2>
          <p>当前为 {PLAN_NAMES[sub.plan]}，开通 {PLAN_NAMES[MIN_PLAN[needed]]} 或更高版本后可使用此功能。</p>
          <button className="sub-primary" onClick={()=>navigate('subscription')}>查看套餐与权益</button></section>:
        activeTab==='teams'?<Teams onEnter={()=>navigate('projects')} onSubscription={()=>navigate('subscription')}/>:
         activeTab==='message'?<Discussions key={user.teamId} projects={projects} userId={user.id} readOnly={isViewOnly}/>:activeTab==='time'||activeTab==='file'?<Activity key={user.teamId+activeTab} kind={activeTab} projects={projects} readOnly={isViewOnly}/>:
         activeTab==='load'||activeTab==='mine'||activeTab==='reports'?<Overview key={user.teamId+activeTab} view={activeTab} projects={projects}
           onTaskCreated={()=>setRefresh(n=>n+1)}/>:
         activeTab === 'portfolios' ? <PortfolioManager projects={projects} readOnly={isViewOnly} /> : activeTab === 'users' && isAdministrator ? (
          <UserManagement key={user.teamId} teamId={user.teamId!} teamName={user.teamName || ''} projects={projects.length} onProjects={()=>navigate('projects')} />
        ) : showingArchive ? (
          <ArchivedProjects key={user.teamId} onBack={() => navigate('projects')}
            onRestored={() => { setRefresh(n => n + 1); navigate('projects') }} />
        ) : (
        <>
        {isAdministrator && importing && <ImportWizard onClose={()=>setImporting(false)} onCreated={project=>{
          dispatch(addProject(project)); setCreating(false); router.push(`/projects/${project.id}`)
        }}/>}
        {creating && isAdministrator && (
          <form onSubmit={handleCreate} className="project-create-form">
            <div className="project-create-header">
              <h2>创建新项目</h2>
              <button type="button" onClick={() => setImporting(true)}>
                <WorkspaceIcon name="upload" size={16} />从文件导入
              </button>
            </div>
            <div className="project-create-grid">
              <label>项目名称
                <input autoFocus required type="text" placeholder="项目名称" maxLength={255} value={newProjectName}
                  onChange={e => setNewProjectName(e.target.value)} />
              </label>
              <label>项目来源
                <select aria-label="项目来源" value={source} disabled={createLoading}
                  onChange={e => { setSource(e.target.value); setTemplateStart(''); setCreateError(null) }}>
                  <option value="">空项目或默认模板</option>
                  {templateId && !template && <option value={source} disabled>{templateLoading ? '正在加载模板…' : '模板不可用'}</option>}
                  {templatesAllowed&&<optgroup label="团队模板">
                    {templates.map(t => <option key={t.id} value={'template:' + t.id}>模板 · {t.name}</option>)}
                    {!templates.length && <option disabled>{templateLoading ? '正在加载…' : '暂无可用模板'}</option>}
                  </optgroup>}
                  <optgroup label="复制自">
                    {projects.filter(p=>p.project_right!=='limited').map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </optgroup>
                </select>
              </label>
            </div>
            {(templateError || (templateId && !template && !templateLoading)) && <p role="alert">{templateError || '该模板已删除或不属于当前团队。'}
              <button type="button" onClick={() => setTemplateRefresh(n => n + 1)}>刷新模板</button></p>}
            <div className="project-create-mode">
              <ProgressModeSwitch context="create" value={newProgressMode} onChange={setNewProgressMode} />
              <p aria-live="polite">{newProgressMode === 'auto'
                ? '按状态日期自动计算进度，到期未完成的任务可填写剩余工期。'
                : '手工填报实际进度，任务状态与完成比例同步。日期到期不会自动完成。'}</p>
            </div>
            {templateId ? template && <ProjectTemplateDetails key={template.id} template={template} start={templateStart}
              valid={templateDateValid} onValidityChange={setTemplateDateValid}
              disabled={createLoading} onStart={setTemplateStart} onDelete={() => {
                setTemplates(rows => rows.filter(t => t.id !== template.id))
                resetSource()
              }}/> : copyFrom ? <p>将复制所选项目的任务和依赖关系，时间精度与原项目一致。</p> : (
              <div className="project-create-grid">
                <fieldset>
                  <legend>时间精度</legend>
                  <label><input type="radio" name="granularity" value="day" checked={newGranularity === 'day'}
                    onChange={() => setNewGranularity('day')} />天级</label>
                  <label><input type="radio" name="granularity" value="hour" checked={newGranularity === 'hour'}
                    onChange={() => setNewGranularity('hour')} />小时级</label>
                  <p>{newGranularity === 'day' ? '按日历日排期' : '按整点排期，拖动时按 1 小时吸附'}，创建后不可更改。</p>
                </fieldset>
                <fieldset>
                  <legend>初始内容</legend>
                  <label><input type="radio" name="template" value="empty" checked={!useTemplate}
                    onChange={() => setUseTemplate(false)} />空项目</label>
                  <label><input type="radio" name="template" value="template" checked={useTemplate}
                    onChange={() => setUseTemplate(true)} />默认模板</label>
                  <p>默认模板含 10 个依次执行的任务，每项 {newGranularity === 'hour' ? '1 小时' : '1 天'}。</p>
                </fieldset>
              </div>
            )}
            {createError && <p role="alert">{createError}</p>}
            <div className="project-create-submit">
              <button type="button" disabled={createLoading} onClick={() => { setCreating(false); resetSource() }}>取消</button>
              <button type="submit" disabled={createLoading || !newProjectName.trim() || (!!templateId && (!template || !templateDateValid))}>
                {createLoading ? '创建中…' : template ? '从模板创建' : '创建'}
              </button>
            </div>
          </form>
        )}

        {unavailable && <div className="project-access-notice" role="status">
          <span>项目已归档、已删除或你没有访问权限。请核对当前工作区，或联系项目管理员。</span>
          <button type="button" aria-label="关闭项目访问提示" onClick={()=>{setUnavailable(false);window.history.replaceState(null,'','/dashboard')}}>×</button>
        </div>}
        <ProjectGallery key={user.teamId} projects={projects} loading={loading} error={loadError}
          canManage={isAdministrator} readOnly={isViewOnly}
          onArchived={() => { setArchived(true); window.history.pushState(null, '', '/dashboard?archived=1') }}
          onImport={() => setImporting(true)} onCreate={() => setCreating(true)} />
        </>
        )}
      </div>
    </WorkspaceShell>
  )
}
