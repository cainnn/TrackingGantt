'use client'
import { useMemo, useState } from 'react'
import type { Task, PlanBaseline } from '@/types'
import { assignedNames, BOARD_STAGES, boardStage, calendarTasks, dayNumber, dayString, leafTasks, type BoardStage, type Resource, type WorkspaceData } from '@/lib/projectWorkspace'
import { computeTimeBasedPercent, computeProjectProgressPercent } from '@/lib/projectProgress'
import { getTodayYmd } from '@/lib/statusDatePolicy'
import { taskScheduleVariance } from '@/lib/planBaseline'
import type { WorkspacePatch } from '@/lib/client/useWorkspace'
import EditTaskModal from '@/components/GanttChart/EditTaskModal'
import {useResourceDirectory} from '@/lib/client/useResourceDirectory'
import VirtualResources from './VirtualResources'
import TaskColumnMenu from '../GanttChart/TaskColumnMenu'
import type {OptionalCol} from '../GanttChart/GanttChart'
import TeamDirectory from '../TeamWorkspace/TeamDirectory'
import WorkloadView from './WorkloadView'
export const PROJECT_VIEWS = { gantt: '甘特图', board: '看板', list: '列表', calendar: '日历', workload: '工作负载', people: '人员', dashboard: '仪表盘' } as const
export type ProjectView = keyof typeof PROJECT_VIEWS
export default function ProjectViews({ resourceTab,setResourceTab,onMembershipChange, columns,onColumnsChange,view, projectId, tasks, statusDate, workspace, members, readOnly, busy, historical, baseline, onSave, onAllocate, onLocate }: {
  resourceTab:'people'|'virtual';setResourceTab:(tab:'people'|'virtual')=>void;
  onMembershipChange:()=>void; columns: OptionalCol[]; onColumnsChange:(cols:OptionalCol[])=>void; view: Exclude<ProjectView, 'gantt'>; projectId: string; tasks: Task[]; statusDate: string | null; workspace: WorkspaceData;
  members: { id: string; username: string; role: string }[]; readOnly: boolean; busy: boolean; historical: boolean; baseline?: PlanBaseline | null;
  onAllocate:(task:Task,element:HTMLElement)=>void; onSave: (patch: WorkspacePatch) => Promise<boolean>; onLocate: (id: string) => void
}) {
  const virtual=useResourceDirectory(projectId,!historical && view==='workload',workspace.revision)
  const allocations=virtual.data?.resources.flatMap(r=>{
    const assigned=virtual.data!.assignments.filter(a=>a.resource_id===r.id)
    return (assigned.length?assigned:[{task_id:null,quantity:0}]).map(a=>({...r,project_id:projectId,task_id:a.task_id,quantity:a.quantity}))
  })
  const [editing, setEditing] = useState<string | null>(null)
  const allLeaves = useMemo(() => leafTasks(tasks), [tasks])
  const names = [...new Set([...workspace.resources.map(r => r.name), ...members.map(m => m.username), ...allLeaves.flatMap(t => assignedNames(t, workspace.taskMeta[t.id]))])].sort((a,b) => a.localeCompare(b,'zh-CN'))
  const filtered = allLeaves
  const selected = tasks.find(t => t.id === editing)
  const disabled = readOnly || busy
  const resources = names.map(name => workspace.resources.find(r => r.name === name) ?? { name, hoursPerDay: 8 })
  const pct = (t: Task) => computeTimeBasedPercent(t, statusDate)
  return <div className={'project-multi-view'+(view==='people'?' people-surface':'')}>
    {view!=='people'&&<div className="view-filterbar"><span>{filtered.length} 项任务 · 状态日期 {statusDate?.slice(0,16).replace('T',' ') || '未设置'} · 使用顶部筛选器筛选所有视图</span></div>}
    {historical && <div className="view-note">历史视图使用快照任务及状态日期；未记录的看板流程、人员容量和工时不套用当前值。</div>}
    {view === 'board' && <Board tasks={filtered} workspace={workspace} statusDate={statusDate} disabled={disabled} onTask={setEditing} onSave={onSave} onAllocate={onAllocate} members={members} names={names} />}
    {view === 'list' && <TaskList columns={columns} onColumnsChange={onColumnsChange} meta={workspace.taskMeta} tasks={filtered} statusDate={statusDate} onTask={setEditing} onLocate={onLocate} onAllocate={onAllocate} disabled={disabled} />}
    {view === 'calendar' && <Calendar meta={workspace.taskMeta} tasks={filtered} statusDate={statusDate} onTask={setEditing} />}
    {view==='workload'&&virtual.error&&<p role="alert">{virtual.error} <button onClick={virtual.reload}>重新加载资源</button></p>}
    {view === 'workload' && <WorkloadView onAllocate={onAllocate} allocations={allocations} tasks={filtered} meta={workspace.taskMeta} resources={resources} statusDate={statusDate} onTask={setEditing} readOnly={disabled} onEstimate={(taskId, effortHours) => void onSave({ action:'task', taskId, patch:{effortHours} })} />}
    {view==='people'&&<div className="resource-tabs" aria-label="项目资源类别">{(['people','virtual'] as const).map(k=><button key={k} aria-pressed={resourceTab===k} onClick={()=>setResourceTab(k)}>{k==='people'?'人员':'虚拟资源'}</button>)}</div>}
    {view==='people'&&resourceTab==='virtual'&&(historical?<p>此历史版本未记录虚拟资源。</p>:<VirtualResources project={projectId} tasks={filtered} readOnly={disabled}/>)}
    {view==='people'&&resourceTab==='people'&&!historical&&<TeamDirectory key={projectId} project={projectId} readOnly={readOnly} onChanged={onMembershipChange}/>}
    {view === 'people' && resourceTab==='people' && <People historical={historical} meta={workspace.taskMeta} resources={resources} members={members} tasks={filtered} disabled={disabled} pct={pct} onTask={setEditing} onSave={onSave} />}
    {view === 'dashboard' && <Dashboard meta={workspace.taskMeta} tasks={filtered} statusDate={statusDate} baseline={baseline} onTask={setEditing} />}
    {!historical && view!=='people' && <div className="view-note">任务名称和日期修改后请点击顶部“保存”。人员分配、工时和看板流程即时保存。</div>}
    {selected && (!readOnly ? <EditTaskModal taskId={selected.id} projectId={projectId} onClose={() => setEditing(null)} /> : <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/15" role="dialog" aria-modal="true" aria-label="只读任务详情"><div className="task-detail-panel view-readonly-detail"><div className="view-heading"><h2>{selected.name}</h2><button onClick={() => setEditing(null)}>关闭</button></div><p>分配：{assignedNames(selected, workspace.taskMeta[selected.id]).join('、') || '未分配'}</p><p>开始：{selected.start_date || '未设置'}</p><p>完成：{selected.end_date || '未设置'}</p><p>按状态日期进度：{pct(selected)}%</p><p className="whitespace-pre-wrap">{selected.note || '暂无注释'}</p><button onClick={() => { setEditing(null); onLocate(selected.id) }}>在甘特图中定位</button></div></div>)}
  </div>
}
function Board({ tasks, workspace, statusDate, disabled, onTask, onSave, onAllocate, members, names }: {
  tasks: Task[]; workspace: WorkspaceData; statusDate: string | null; disabled: boolean; onTask: (id: string) => void
  onSave: (patch: WorkspacePatch) => Promise<boolean>; onAllocate: (task: Task, button: HTMLElement) => void
  members: { id: string; username: string }[]; names: string[]
}) {
  const [group, setGroup] = useState('stage'), [limit, setLimit] = useState(50)
  const groups = group === 'stage' ? Object.entries(BOARD_STAGES) : ['', ...names].map(n => [n, n || '未分配'])
  const people = (t: Task) => assignedNames(t, workspace.taskMeta[t.id])
  const move = (task: Task, source: string, destination: string) => {
    if (disabled || source === destination) return
    if (group === 'stage') {
      void onSave({ action: 'task', taskId: task.id, patch: { stage: destination as BoardStage } })
      return
    }
    const member = members.find(m => m.username === destination)
    if (destination && !member) return
    const entry = workspace.taskMeta[task.id]
    const legacy = members.find(m => m.username === task.assignee)
    const current = entry?.people ?? (legacy ? [{ userId: legacy.id, username: legacy.username, hours: entry?.effortHours ?? 0 }] : [])
    const next = current.filter(p => p.username !== source)
    if (member && !next.some(p => p.userId === member.id)) {
      next.push({ userId: member.id, username: member.username, hours: current.find(p => p.username === source)?.hours ?? 0 })
    }
    void onSave({ action: 'people', taskId: task.id, people: destination ? next : [] })
  }
  return <section className="view-panel" aria-label="任务看板"><div className="view-heading"><h2>任务看板</h2>
    <select aria-label="看板分组" value={group} onChange={e => { setGroup(e.target.value); setLimit(50) }}>
      <option value="stage">按流程状态</option><option value="assignee">按分配人员</option>
    </select></div><div className="board-columns">{groups.map(([key, label]) => {
      const rows = tasks.filter(t => group === 'stage' ? boardStage(t, workspace.taskMeta, statusDate) === key
        : key ? people(t).includes(key) : !people(t).length)
      const canDrop = !disabled && (group === 'stage' || !key || members.some(m => m.username === key))
      return <section key={key} className="board-column" onDragOver={e => { if (canDrop) e.preventDefault() }}
        onDrop={e => {
          if (!canDrop) return
          e.preventDefault()
          const task = tasks.find(t => t.id === e.dataTransfer.getData('text/task-id'))
          if (task) move(task, e.dataTransfer.getData('text/source-group'), key)
        }}>
        <h3>{label}<span>{rows.length}</span></h3>{rows.slice(0,limit).map(t => <article className="board-task" draggable={!disabled}
          onDragStart={e => { e.dataTransfer.setData('text/task-id', t.id); e.dataTransfer.setData('text/source-group', key) }} key={t.id}>
          <button className="board-task-title" onClick={() => onTask(t.id)}>{t.name}</button>
          <small>{t.start_date?.slice(0,10) || '待排期'} → {t.end_date?.slice(0,10) || '待排期'}</small>
          <div className="board-task-progress"><i style={{width:computeTimeBasedPercent(t,statusDate)+'%'}} /></div>
          <div className="board-task-footer"><button disabled={disabled} title={'分配人员 · '+t.name} onClick={e => onAllocate(t,e.currentTarget)}>分配 · {people(t).join('、') || '未分配'}</button>
            {group === 'stage' && <select aria-label={t.name+'看板分组'} disabled={disabled} value={key} onChange={e => move(t,key,e.target.value)}>
              {groups.map(([k,l]) => <option value={k} key={k}>{l}</option>)}</select>}
          </div></article>)}
        {rows.length > limit && <button onClick={() => setLimit(n=>n+50)}>再显示 50 项</button>}
      </section>
    })}</div></section>
}
const listColumns: {key:OptionalCol;label:string}[] = [
  {key:'assigned',label:'分配'},{key:'start',label:'开始'},{key:'end',label:'完成'},{key:'pct',label:'进度'},
]
function TaskList({tasks,statusDate,onTask,onLocate,onAllocate,columns,onColumnsChange,meta,disabled}:{
  tasks:Task[];statusDate:string|null;onTask:(id:string)=>void;onLocate:(id:string)=>void;
  onAllocate:(task:Task,button:HTMLElement)=>void;columns:OptionalCol[];onColumnsChange:(cols:OptionalCol[])=>void;
  meta:WorkspaceData['taskMeta'];disabled:boolean
}) {
  const visible=columns.filter(key=>listColumns.some(c=>c.key===key))
  const [sort,setSort]=useState('order'),[page,setPage]=useState(0)
  const sorted=[...tasks].sort((a,b)=>sort==='name'?a.name.localeCompare(b.name,'zh-CN'):sort==='end'?(a.end_date||'9999').localeCompare(b.end_date||'9999'):sort==='progress'?computeTimeBasedPercent(b,statusDate)-computeTimeBasedPercent(a,statusDate):a.order_index-b.order_index)
  const current=Math.min(page,Math.max(0,Math.ceil(sorted.length/50)-1))
  return <section className="view-panel" aria-label="任务列表"><div className="view-heading"><h2>任务列表</h2><select aria-label="任务列表排序" value={sort} onChange={e=>{setSort(e.target.value);setPage(0)}}><option value="order">任务顺序</option><option value="name">名称</option><option value="end">完成日期</option><option value="progress">完成进度</option></select></div><div className="load-table-scroll"><table className="workspace-table"><thead><tr><th>任务名称</th>{visible.map(key=><th key={key}>{listColumns.find(c=>c.key===key)?.label}</th>)}
    <th><TaskColumnMenu selected={columns} onChange={onColumnsChange} columns={listColumns}/></th></tr></thead><tbody>
    {sorted.slice(current*50,current*50+50).map(t=><tr key={t.id}><td><button onClick={()=>onTask(t.id)}>{t.task_code}　{t.is_milestone?'◆ ':''}{t.name}</button></td>
      {visible.map(key=><td key={key}>{key==='assigned'?<button disabled={disabled} title={'分配人员 · '+t.name} onClick={e=>onAllocate(t,e.currentTarget)}>{[...assignedNames(t, meta[t.id]),...(meta[t.id]?.virtualNames??[])].join('、')||'未分配'}</button>
        :key==='pct'?computeTimeBasedPercent(t,statusDate)+'%':t[key==='start'?'start_date':'end_date']?.slice(0,16).replace('T',' ')||'—'}</td>)}
      <td><button onClick={()=>onLocate(t.id)}>定位</button></td></tr>)}</tbody></table></div>{!tasks.length&&<div className="workspace-empty">没有匹配的任务</div>}<div className="overview-pagination"><button disabled={!current} onClick={()=>setPage(current-1)}>上一页</button><span>{current+1} / {Math.max(1,Math.ceil(tasks.length/50))}</span><button disabled={(current+1)*50>=tasks.length} onClick={()=>setPage(current+1)}>下一页</button></div></section>
}
function Calendar({meta,tasks,statusDate,onTask}:{meta:WorkspaceData['taskMeta'];tasks:Task[];statusDate:string|null;onTask:(id:string)=>void}) {
  const [month,setMonth]=useState<string|null>(null),[day,setDay]=useState<number|null>(null)
  const current=(month||statusDate||getTodayYmd()).slice(0,7),first=dayNumber(current+'-01')!,weekday=(new Date(first*86400000).getUTCDay()+6)%7,start=first-weekday
  const move=(n:number)=>{const d=new Date(first*86400000);d.setUTCMonth(d.getUTCMonth()+n);setMonth(d.toISOString().slice(0,7))}
  return <section className="view-panel" aria-label="任务日历"><div className="view-heading"><h2>任务日历 · {current}</h2><div className="view-controls"><button onClick={()=>move(-1)}>上月</button><input type="month" aria-label="日历月份" value={current} onChange={e=>e.target.value&&setMonth(e.target.value)} /><button onClick={()=>move(1)}>下月</button><button onClick={()=>setMonth(null)}>状态日期所在月</button></div></div><div className="calendar-week">{['周一','周二','周三','周四','周五','周六','周日'].map(d=><span key={d}>{d}</span>)}</div><div className="calendar-grid">{Array.from({length:42},(_,i)=>{const d=start+i,date=dayString(d),rows=calendarTasks(tasks,d);return <div key={d} className={`calendar-day ${date.slice(0,7)!==current?'other-month':''} ${date===statusDate?.slice(0,10)?'status-day':''}`}><button className="calendar-date" onClick={()=>setDay(d)}>{date.slice(8)}{date===statusDate?.slice(0,10)&&' · 状态日期'}</button>{rows.slice(0,3).map(t=><button key={t.id} className="calendar-task" onClick={()=>onTask(t.id)} title={t.name}>{t.is_milestone?'◆ ':''}{t.name}</button>)}{rows.length>3&&<button onClick={()=>setDay(d)}>还有 {rows.length-3} 项</button>}</div>})}</div>{day!==null&&<div className="view-card"><div className="view-heading"><h3>{dayString(day)} 的任务</h3><button onClick={()=>setDay(null)}>关闭</button></div>{calendarTasks(tasks,day).map(t=><button className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>{t.name} · {assignedNames(t,meta[t.id]).join('、')||'未分配'}</button>)}{!calendarTasks(tasks,day).length&&<p>当日无任务</p>}</div>}</section>
}
function People({historical,meta,resources,members,tasks,disabled,pct,onTask,onSave}:{historical:boolean;meta:WorkspaceData['taskMeta'];resources:Resource[];members:{id:string;username:string;role:string}[];tasks:Task[];disabled:boolean;pct:(t:Task)=>number;onTask:(id:string)=>void;onSave:(p:WorkspacePatch)=>Promise<boolean>}) {
  const [selected,setSelected]=useState<string|null>(null)
  const memberNames=new Set(members.map(m=>m.username))
  const projectResources=historical?resources:resources.filter(r=>memberNames.has(r.name))
  return <section className="view-panel" aria-label="项目人员"><div className="view-heading"><div><h2>人员工作负载</h2><p>设置每日可用工时，查看按状态日期统计的任务进度。</p></div></div><div className="people-grid">{projectResources.map(r=>{const assigned=tasks.filter(t=>meta[t.id]?.people?.some(p=>p.username===r.name)??t.assignee===r.name),member=members.find(m=>m.username===r.name);return <article className="view-card" key={r.name}><div className="person-avatar">{r.name.slice(0,1)}</div><h3>{r.name}</h3><p>{member?member.role==='view'?'只读成员':member.role==='administrator'?'管理员':'项目成员':'人员资源'}</p><p>{assigned.length} 项任务 · {assigned.filter(t=>pct(t)>=100).length} 项按状态日期已完成</p><label>每日容量 <input type="number" aria-label={`${r.name}每日容量`} min={0} max={24} step={0.5} key={`${r.name}-${r.hoursPerDay}`} defaultValue={r.hoursPerDay} disabled={disabled} onBlur={e=>{const h=Number(e.target.value);if(e.target.value!==''&&Number.isFinite(h)&&h>=0&&h<=24&&h!==r.hoursPerDay)void onSave({action:'resources',resources:resources.map(x=>x.name===r.name?{...x,hoursPerDay:h}:x)})}} /> 小时</label><button className="person-tasks-button" onClick={()=>setSelected(r.name)}>查看任务</button></article>})}</div>{!projectResources.length&&<div className="workspace-empty">可从团队选择成员，或生成项目邀请链接。</div>}{selected&&<div className="view-card"><div className="view-heading"><h3>{selected} 的任务</h3><button onClick={()=>setSelected(null)}>关闭</button></div>{tasks.filter(t=>meta[t.id]?.people?.some(p=>p.username===selected)??t.assignee===selected).map(t=><button className="calendar-task" onClick={()=>onTask(t.id)} key={t.id}>{t.name} · {pct(t)}%</button>)}</div>}</section>
}
function Dashboard({meta,tasks,statusDate,baseline,onTask}:{meta:WorkspaceData['taskMeta'];tasks:Task[];statusDate:string|null;baseline?:PlanBaseline|null;onTask:(id:string)=>void}) {
  const p=computeProjectProgressPercent(tasks,statusDate),done=tasks.filter(t=>computeTimeBasedPercent(t,statusDate)>=100),started=tasks.filter(t=>{const n=computeTimeBasedPercent(t,statusDate);return n>0&&n<100})
  const base=new Map(baseline?.tasks.map(t=>[t.id,t])??[]),delayed=tasks.filter(t=>base.has(t.id)&&(taskScheduleVariance(t,base.get(t.id)!).finish??0)>0)
  const owners=[...new Set(tasks.flatMap(t=>{const names=assignedNames(t,meta[t.id]);return names.length?names:['未分配']}))],milestones=tasks.filter(t=>t.is_milestone).sort((a,b)=>(a.end_date||'').localeCompare(b.end_date||''))
  return <section className="view-panel" aria-label="项目仪表盘"><div className="view-heading"><div><h2>项目仪表盘</h2><p>以状态日期为进度截面；延期与固定项目基线比较。</p></div></div><div className="overview-metrics"><div><span>项目进度</span><strong>{p}%</strong></div><div><span>进行中 / 总任务</span><strong>{started.length} / {tasks.length}</strong></div><div><span>已完成</span><strong>{done.length}</strong></div><div><span>完成日期偏离基线</span><strong>{baseline?delayed.length:'—'}</strong><small>{baseline?'任务数':'尚未设置固定基线'}</small></div></div><div className="dashboard-panels"><div className="view-card"><h3>任务进度分布</h3>{[['未开始',tasks.length-done.length-started.length],['进行中',started.length],['已完成',done.length]].map(([label,count])=><div className="dashboard-bar" key={label}><span>{label}</span><div><i style={{width:`${tasks.length?Number(count)/tasks.length*100:0}%`}} /></div><strong>{count}</strong></div>)}</div><div className="view-card"><h3>人员任务分布</h3>{owners.map(n=><div className="dashboard-bar" key={n}><span>{n}</span><div><i style={{width:`${tasks.filter(t=>(n==='未分配'?!assignedNames(t,meta[t.id]).length:assignedNames(t,meta[t.id]).includes(n))).length/Math.max(1,tasks.length)*100}%`}} /></div><strong>{tasks.filter(t=>(n==='未分配'?!assignedNames(t,meta[t.id]).length:assignedNames(t,meta[t.id]).includes(n))).length}</strong></div>)}</div><div className="view-card"><h3>里程碑</h3>{milestones.length?milestones.map(t=><button className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>◆ {t.name} · {t.end_date?.slice(0,10)||'未安排'} · {computeTimeBasedPercent(t,statusDate)}%</button>):<p>暂无里程碑</p>}</div><div className="view-card"><h3>基线偏差关注</h3>{baseline?delayed.length?delayed.slice(0,50).map(t=><button className="calendar-task" key={t.id} onClick={()=>onTask(t.id)}>{t.name} · 当前完成 {t.end_date?.slice(0,10)}</button>):<p>没有完成日期延后的任务</p>:<p>请在顶部「任务基线」中设定固定基线。</p>}</div></div></section>
}
