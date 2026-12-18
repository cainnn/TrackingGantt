'use client'
import { useMemo, useState, type ReactNode } from 'react'
import type { ProgressMode, Task, PlanBaseline } from '@/types'
import { assignedNames, leafTasks, workspaceProgress, type Resource, type WorkspaceData } from '@/lib/projectWorkspace'
import Board, { type BoardOverdue } from './BoardView'
import Calendar from './CalendarView'
import Dashboard from './ProjectDashboard'
import {useCreateProjectTask} from '@/lib/client/useCreateProjectTask'
import type { WorkspacePatch } from '@/lib/client/useWorkspace'
import TaskCustomFieldsPanel from '@/components/GanttChart/TaskCustomFieldsPanel'
import EditTaskModal from '@/components/GanttChart/EditTaskModal'
import TaskDependencySummary from '@/components/GanttChart/TaskDependencySummary'
import {useResourceDirectory} from '@/lib/client/useResourceDirectory'
import VirtualResources from './VirtualResources'
import TaskList from './TaskList'
import { taskCustomFields, formatCustomValue } from '@/lib/taskCustomFields'
import { useAppSelector } from '@/store/hooks'
import { PROJECT_RIGHTS,type ProjectRight } from '@/lib/projectRights'
import TeamDirectory from '../TeamWorkspace/TeamDirectory'
import type { LoadMember } from '@/lib/workloadCalendar'
import WorkloadView from './WorkloadView'
import './views.css'
export const PROJECT_VIEWS = { gantt: '甘特图', board: '看板', list: '列表', sheets: '共享表格', calendar: '日历', workload: '工作负载', people: '人员', dashboard: '仪表盘' } as const
export type ProjectView = keyof typeof PROJECT_VIEWS
export default function ProjectViews({ locations, onCollaborate, overdue, right,onResourcesChanged, settings, initialFieldsOpen, resourceTab,setResourceTab,onMembershipChange, shared,filter,view, projectId, tasks, statusDate,progressMode, workspace, members, readOnly, busy, historical, baseline, onSave, onAllocate, onLocate }: {
  locations: ReadonlyMap<string, import('@/lib/taskNavigation').TaskLocation>
  onCollaborate?:(id:string)=>void
  right?:ProjectRight|null
  overdue?:BoardOverdue
  initialFieldsOpen?: boolean
  resourceTab:'people'|'virtual';setResourceTab:(tab:'people'|'virtual')=>void;
  onResourcesChanged: (ids: string[]) => void
  settings?: import('@/lib/projectSettings').ProjectSettings | null
  onMembershipChange:()=>void; shared:boolean; filter:ReactNode; view: Exclude<ProjectView, 'gantt'|'sheets'>; projectId: string; tasks: Task[]; statusDate: string | null; progressMode:ProgressMode; workspace: WorkspaceData;
  members: (LoadMember & { role: string;project_right?:ProjectRight })[]; readOnly: boolean; busy: boolean; historical: boolean; baseline?: PlanBaseline | null;
  onAllocate:(task:Task,element:HTMLElement)=>void; onSave: (patch: WorkspacePatch) => Promise<boolean>; onLocate: (id: string) => void
}) {
  const create=useCreateProjectTask(projectId,statusDate)
  const projectViewer=useAppSelector(s=>!!s.auth.user?.viewProjectId)
  const virtual=useResourceDirectory(projectId,!historical && !shared && view==='workload',workspace.revision)
  const allocations=useMemo(()=>virtual.data?.resources.flatMap(r=>{
    const assigned=virtual.data!.assignments.filter(a=>a.resource_id===r.id)
    return (assigned.length?assigned:[{task_id:null,quantity:0}]).map(a=>({...r,project_id:projectId,task_id:a.task_id,quantity:a.quantity,dailyHours:'dailyHours' in a?a.dailyHours:undefined}))
  })??[],[virtual.data,projectId])
  const [customTab,setCustomTab] = useState(false)
  const legacyFields = useAppSelector(s=>s.tasks.viewSnapshot ? s.tasks.viewSnapshot.customFields : s.project.currentProject?.custom_fields)
  const [editing, setEditing] = useState<string | null>(null)
  const allLeaves = useMemo(() => leafTasks(tasks), [tasks])
  const names = [...new Set([...workspace.resources.map(r => r.name), ...members.map(m => m.username), ...allLeaves.flatMap(t => assignedNames(t, workspace.taskMeta[t.id]))])].sort((a,b) => a.localeCompare(b,'zh-CN'))
  const filtered = allLeaves
  const selected = tasks.find(t => t.id === editing)
  const disabled = readOnly || busy
  const resources = names.map(name => workspace.resources.find(r => r.name === name) ?? { name, hoursPerDay: 8, ...members.find(m=>m.username===name)?.calendar })
  const pct = (t: Task) => workspaceProgress(t, workspace.taskMeta, statusDate,progressMode,settings)
  return <div className={'project-multi-view'+(view==='people'?' people-surface':view==='list'?' list-surface':view==='board'?' board-surface':view==='calendar'?' calendar-surface':'')}>
    {view!=='people'&&view!=='list'&&view!=='board'&&view!=='calendar'&&<div className="view-filterbar"><span><strong>{filtered.length}</strong> 项任务<span> · {progressMode === 'manual' ? '按实际填报进度' : '状态日期 ' + (statusDate?.slice(0,16).replace('T',' ') || '未设置')}</span></span>{filter}</div>}
    {historical && <div className="view-note">历史视图使用快照任务及状态日期；未记录的看板流程、人员容量和工时不套用当前值。</div>}
    {view === 'board' && <Board overdue={overdue} onLocate={onLocate} filter={filter} settings={settings} progressMode={progressMode} create={create} tasks={filtered} workspace={workspace} statusDate={statusDate} disabled={disabled||shared} onTask={setEditing} onSave={onSave} onAllocate={onAllocate} members={members} names={names} />}
    {view === 'list' && <TaskList locations={locations} initialFieldsOpen={initialFieldsOpen} progressMode={progressMode} projectId={projectId} tasks={filtered} statusDate={statusDate} workspace={workspace} historical={historical} disabled={disabled}
      shared={shared} filter={filter} onSave={onSave} onTask={(id,custom=false)=>{setCustomTab(custom);setEditing(id)}} onLocate={onLocate} onAllocate={onAllocate} />}
    {view === 'calendar' && <Calendar filter={filter} calendar={settings?.calendar} todayMarker={progressMode === 'manual' && !historical} create={create} disabled={disabled||shared} meta={workspace.taskMeta} tasks={filtered} statusDate={statusDate} onTask={setEditing} />}
    {view==='workload'&&virtual.error&&<p role="alert">{virtual.error} <button onClick={virtual.reload}>重新加载资源</button></p>}
    {view === 'workload' && <WorkloadView projectId={projectId} members={members} allowGlobal={!shared&&!historical&&!projectViewer}
      onAllocate={onAllocate} allocations={allocations} tasks={filtered} meta={workspace.taskMeta} resources={workspace.resources} statusDate={statusDate} onTask={setEditing} readOnly={disabled||shared} onEstimate={(taskId, effortHours) => void onSave({ action:'task', taskId, patch:{effortHours} })} />}
    {view==='people'&&!shared&&right!=='limited'&&<div className="resource-tabs" aria-label="项目资源类别">{(['people','virtual'] as const).map(k=><button key={k} aria-pressed={resourceTab===k} onClick={()=>setResourceTab(k)}>{k==='people'?'团队成员':'虚拟资源'}</button>)}</div>}
    {view==='people'&&!shared&&right!=='limited'&&resourceTab==='virtual'&&(historical?<p>此历史版本未记录虚拟资源。</p>:<VirtualResources onResourcesChanged={onResourcesChanged} project={projectId} tasks={filtered} readOnly={disabled}/>)}
    {view==='people'&&!shared&&(right==='limited'||resourceTab==='people')&&!historical&&<TeamDirectory key={projectId} project={projectId} readOnly={readOnly} onChanged={onMembershipChange}/>}
    {view==='people'&&shared&&<p className="view-note">项目成员可在团队工作区查看人员和资源。</p>}
    {view === 'people' && !shared && right!=='limited' && resourceTab==='people' && <People savedResources={workspace.resources} historical={historical} meta={workspace.taskMeta} resources={resources} members={members} tasks={filtered} disabled={disabled||right==='editor'} pct={pct} onTask={setEditing} onSave={onSave} />}
    {view === 'dashboard' && <Dashboard settings={settings} progressMode={progressMode} projectId={projectId} revision={workspace.revision} live={!shared&&!historical} meta={workspace.taskMeta} tasks={filtered} statusDate={statusDate} baseline={baseline} onTask={setEditing} />}
    {!historical && !readOnly && view!=='people' && view!=='list' && <div className="view-note">任务名称和日期修改后请点击顶部“保存”。人员分配、工时和看板流程即时保存。</div>}
    {selected && (!readOnly && !customTab ? <EditTaskModal key={selected.id} taskId={selected.id} projectId={projectId} onClose={() => setEditing(null)} /> : customTab ? <TaskCustomFieldsPanel task={selected} fields={taskCustomFields(selected,legacyFields)} onClose={()=>setEditing(null)}/> : <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/15" role="dialog" aria-modal="true" aria-label="只读任务详情"><div className="task-detail-panel view-readonly-detail"><div className="view-heading"><h2>{selected.name}</h2><button onClick={() => setEditing(null)}>关闭</button></div><p>分配：{assignedNames(selected, workspace.taskMeta[selected.id]).join('、') || '未分配'}</p><p>开始：{selected.start_date || '未设置'}</p><p>完成：{selected.end_date || '未设置'}</p><p>完成比例：{pct(selected)}%</p>
      <TaskDependencySummary key={selected.id} id={selected.id} onClose={()=>setEditing(null)} />
      {onCollaborate&&<button className="open-assignment" type="button" onClick={()=>{setEditing(null);onCollaborate(selected.id)}}>任务协作</button>}<dl>{taskCustomFields(selected,legacyFields).filter(f=>!f.archived).map(f=><div key={f.id}><dt>{f.name}</dt><dd>{formatCustomValue(selected.custom_values?.[f.id],f)||'—'}</dd></div>)}</dl><p className="whitespace-pre-wrap">{selected.note || '暂无注释'}</p><button onClick={() => { setEditing(null); onLocate(selected.id) }}>在甘特图中定位</button></div></div>)}
  </div>
}
function People({savedResources,historical,meta,resources,members,tasks,disabled,pct,onTask,onSave}:{savedResources:Resource[];historical:boolean;meta:WorkspaceData['taskMeta'];resources:Resource[];members:(LoadMember & {role:string;project_right?:ProjectRight})[];tasks:Task[];disabled:boolean;pct:(t:Task)=>number;onTask:(id:string)=>void;onSave:(p:WorkspacePatch)=>Promise<boolean>}) {
  const [selected,setSelected]=useState<string|null>(null)
  function change(resource:Resource, patch:Partial<Resource>){
    const updated={...resource,...patch}
    const next=savedResources.some(r=>r.name===resource.name)?savedResources.map(r=>r.name===resource.name?updated:r):[...savedResources,updated]
    void onSave({action:'resources',resources:next})
  }
  const memberNames=new Set(members.map(m=>m.username))
  const projectResources=historical?resources:resources.filter(r=>memberNames.has(r.name))
  function assignments(name:string) {
    const uid=members.find(m=>m.username===name)?.id
    return tasks.filter(t=>historical
      ?(meta[t.id]?.people?.some(p=>p.username===name)??t.assignee===name)
      :!!uid&&meta[t.id]?.people?.some(p=>p.userId===uid))
  }
  return <section className="view-panel" aria-label="项目人员">
    <div className="view-heading"><div><h2>人员工作负载</h2>
      <p>{historical?'以下为历史快照中的任务分配。':'默认沿用工作区成员日历。此处更改只用于当前项目，跨项目汇总仍使用工作区日历。'}</p>
    </div></div>
    <div className="people-grid">{projectResources.map(r=>{
      const assigned=assignments(r.name),member=members.find(m=>m.username===r.name)
      const local=savedResources.some(saved=>saved.name===r.name)
      return <article className="view-card" key={r.name}>
        <div className="person-avatar">{r.name.slice(0,1)}</div><h3>{r.name}</h3>
        <p>{member?member.project_right?PROJECT_RIGHTS[member.project_right].label:member.role==='view'?'只读成员':member.role==='administrator'?'管理员':'项目成员':'人员资源'}</p>
        <p>{assigned.length} 项任务 · {assigned.filter(t=>pct(t)>=100).length} 项已完成</p>
        {!historical&&<div className="project-capacity-source">
          <span>{local?'当前项目单独设置':'沿用工作区日历'}</span>
          {local&&!disabled&&<button type="button" aria-label={r.name+'恢复工作区日历'}
            onClick={()=>void onSave({action:'resources',resources:savedResources.filter(s=>s.name!==r.name)})}>恢复工作区日历</button>}
        </div>}
        <label>每日容量 <input type="number" aria-label={`${r.name}每日容量`} min={0} max={24} step={0.01}
          key={`${r.name}-${r.hoursPerDay}`} defaultValue={r.hoursPerDay} disabled={disabled}
          onBlur={e=>{
            const h=Number(e.target.value)
            if(e.target.value!==''&&e.target.validity.valid&&h!==r.hoursPerDay)change(r,{hoursPerDay:h})
            else e.target.value=String(r.hoursPerDay)
          }}/> 小时</label>
      <fieldset className="person-calendar"><legend>工作日</legend>{[1,2,3,4,5,6,0].map(d=>{
        const days=r.workdays??[1,2,3,4,5], checked=days.includes(d)
        return <label key={d}><input type="checkbox" disabled={disabled} checked={checked} aria-label={r.name+' 周'+'日一二三四五六'[d]}
          onChange={()=>change(r,{workdays:checked?days.filter(v=>v!==d):[...days,d]})}/>{'日一二三四五六'[d]}</label>
      })}</fieldset><button className="person-tasks-button" onClick={()=>setSelected(r.name)}>查看任务</button></article>})}</div>{!projectResources.length&&<div className="workspace-empty">可从团队选择成员，或生成项目邀请链接。</div>}{selected&&<div className="view-card"><div className="view-heading"><h3>{selected} 的任务</h3><button onClick={()=>setSelected(null)}>关闭</button></div>{assignments(selected).map(t=><button className="calendar-task" onClick={()=>onTask(t.id)} key={t.id}>{t.name} · {pct(t)}%</button>)}</div>}</section>
}
