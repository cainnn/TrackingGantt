'use client'
import { useBenefit } from '@/lib/client/useBenefit'
import ListAddRow from './ListAddRow'
import TaskOwnerLabel from '../TaskOwnerLabel'
import WorkspaceIcon from '../WorkspaceIcon'
import { isHourlyProject } from '../../lib/projectPrecision'
import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ProgressMode, Task, TaskCustomField } from '@/types'
import { acceptsStage, boardStage, finishedStage, workspaceProgress, type BoardStage, type WorkspaceData } from '@/lib/projectWorkspace'
import { canSeeBudget } from '@/lib/projectRights'
import { parseBudgetCents } from '@/lib/projectBudget'
import { DEFAULT_LIST_COLUMNS, LIST_COLUMNS, LIST_STAGES, canAddListField, groupListTasks, listAttributeColumns, listAssignees, listBudgetCents, type ListGroup, type ListSort } from '@/lib/projectTaskList'
import { formatCustomValue, taskCustomFields } from '@/lib/taskCustomFields'
import EditTaskModal, { type FieldRequest } from '../GanttChart/EditTaskModal'
import { useCreateProjectTask } from '@/lib/client/useCreateProjectTask'
import { exportWorkspaceTable } from '@/lib/client/exportWorkspaceTable'
import { useResourceDirectory } from '@/lib/client/useResourceDirectory'
import type { WorkspacePatch } from '@/lib/client/useWorkspace'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { undoDraft, redoDraft } from '@/store/draftHistory'
import { setSelectedIds } from '@/store/slices/tasksSlice'
import TaskColumnMenu from '../GanttChart/TaskColumnMenu'

type Layout = { grouped: boolean; group: ListGroup; sort: ListSort; reverse: boolean; columns: string[] }
const defaultLayout: Layout = { grouped:true, group:'stage', sort:'order', reverse:false, columns:DEFAULT_LIST_COLUMNS }
function readLayout(key: string): Layout {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (v && typeof v.grouped === 'boolean' && typeof v.reverse === 'boolean'
        && ['stage','assigned','type'].includes(v.group) && ['order','name','end','progress'].includes(v.sort)
        && Array.isArray(v.columns) && v.columns.every((s:unknown) => typeof s === 'string')) return v
  } catch { /* Use the default when storage is unavailable. */ }
  return defaultLayout
}
const currency = new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'})
type AddTarget = { stage?:BoardStage; milestone?:boolean }
type Props = {
  locations: ReadonlyMap<string, import('@/lib/taskNavigation').TaskLocation>
  initialFieldsOpen?: boolean
  projectId:string; tasks:Task[]; statusDate:string|null; progressMode:ProgressMode; workspace:WorkspaceData; historical:boolean; disabled:boolean
  shared:boolean; filter:ReactNode; onTask:(id:string, custom?:boolean)=>void; onLocate:(id:string)=>void
  onAllocate:(task:Task,element:HTMLElement)=>void; onSave:(p:WorkspacePatch)=>Promise<boolean>
}
export default function TaskList({locations,initialFieldsOpen,projectId,tasks,statusDate,progressMode,workspace,historical,disabled,shared,filter,onTask,onLocate,onAllocate,onSave}:Props) {
  const createTask = useCreateProjectTask(projectId,statusDate)
  const dispatch = useAppDispatch()
  const userId = useAppSelector(s=>s.auth.user?.id)
  const allTasks = useAppSelector(s=>s.tasks.viewSnapshot?.tasks ?? s.tasks.tasks)
  const selected = useAppSelector(s=>s.tasks.selectedIds)
  const project = useAppSelector(s=>s.project.currentProject)
  const legacyFields = useAppSelector(s=>s.tasks.viewSnapshot ? s.tasks.viewSnapshot.customFields : s.project.currentProject?.custom_fields)
  const history = useAppSelector(s=>s.draft)
  const previewMode = !disabled && !historical && !!history.baseline && (history.baseline.progressMode ?? 'auto') !== progressMode
  const savedIds = useMemo(()=>new Set(history.baseline?.tasks.map(t=>t.id)),[history.baseline])
  const storageKey = 'project-task-list-v1-'+(shared?'guest':userId)+'-'+projectId
  const [layout,setLayout] = useState(()=>readLayout(storageKey))
  const [collapsed,setCollapsed] = useState<Set<string>>(new Set())
  const [limit,setLimit] = useState(100)
  const [adding,setAdding] = useState<AddTarget|null>(null)
  const [name,setName] = useState('')
  const [exportError,setExportError] = useState('')
  const [exporting,setExporting] = useState(false)
  const editFields=useBenefit('customFields')
  const budgetAllowed=useBenefit('budget') && canSeeBudget(project?.project_right)
  const showLiveBudget = budgetAllowed && !historical && !shared && layout.columns.includes('budget')
  const settings = useAppSelector(s=>s.tasks.viewSnapshot ? s.tasks.viewSnapshot.projectSettings : s.project.currentProject?.project_settings)
  const manualBudget = showLiveBudget && settings?.autoBudget === false
  const budgetPending = manualBudget && history.baseline?.projectSettings?.autoBudget !== false
  const resource = useResourceDirectory(projectId,showLiveBudget && !manualBudget,workspace.revision)
  const budgets = useMemo(() => manualBudget ? new Map(tasks.map(t => [t.id, workspace.taskMeta[t.id]?.budgetCents ?? 0]))
    : showLiveBudget && resource.data ? listBudgetCents(resource.data, tasks, settings,workspace.taskMeta) : null,
    [resource.data, tasks, settings, workspace.taskMeta, manualBudget, showLiveBudget])
  const groups = useMemo(()=>groupListTasks(tasks,workspace.taskMeta,statusDate,layout.grouped?layout.group:null,layout.sort,layout.reverse,progressMode,settings),
    [settings, tasks,workspace.taskMeta,statusDate,progressMode,layout])
  const attributes = useMemo(()=>listAttributeColumns(allTasks,legacyFields),[allTasks,legacyFields])
  const taskNames = useMemo(()=>new Map(allTasks.map(t=>[t.id,t.name])),[allTasks])
  const attributeChoices = Array.from(attributes.byKey.values(),({key,label})=>({key,label}))
  const available = [...LIST_COLUMNS.filter(c=>budgetAllowed||c.key!=='budget'),...attributeChoices.map(c=>({...c,group:'自定义字段'}))]
  const selectedKeys = attributes.resolve(layout.columns)
  const columns = selectedKeys.flatMap(key=>available.find(c=>c.key===key)??[])
  const active = selected.length===1 ? tasks.find(t=>t.id===selected[0]) : undefined
  const [fieldTarget,setFieldTarget] = useState<{id:string;request:FieldRequest}|null>(null)
  const targetTask = allTasks.find(t=>t.id===fieldTarget?.id && !t.is_deleted)
  function openFields(task:Task,request:FieldRequest={mode:'values'}) {
    dispatch(setSelectedIds([task.id]))
    if(disabled||!editFields) onTask(task.id,true)
    else setFieldTarget({id:task.id,request})
  }
  function showNewFields(fields:TaskCustomField[]) {
    if(!targetTask) return
    const previous=taskCustomFields(targetTask,legacyFields)
    const added=fields.filter(f=>!f.archived && !previous.some(p=>!p.archived && p.id===f.id))
    if(!added.length) return
    const updated=listAttributeColumns(allTasks.map(t=>t.id===targetTask.id?{...t,custom_fields:fields}:t),legacyFields)
    const newKeys=[...updated.byKey.values()].filter(c=>added.some(f=>f.id===c.byTask.get(targetTask.id)?.id)).map(c=>c.key)
    configure({columns:[...new Set([...updated.resolve(layout.columns),...newKeys].flatMap(updated.persist))]})
  }
  const day = (s:string|null)=>s ? s.slice(0,isHourlyProject(project?.time_granularity)?16:10).replace('T',' ').replaceAll('-','/') : ''
  function configure(changes:Partial<Layout>) {
    const next = {...layout,...changes}
    setLayout(next)
    setLimit(100)
    if ('group' in changes || 'grouped' in changes) setCollapsed(new Set())
    try { localStorage.setItem(storageKey,JSON.stringify(next)) } catch { /* In-memory layout still works. */ }
  }
  function showColumns(keys:string[]) {
    configure({columns:[...new Set(keys.flatMap(attributes.persist))]})
  }
  function amount(rows:Task[]) {
    if (!budgets) return '—'
    return currency.format(rows.reduce((sum,t)=>sum+(budgets.get(t.id)??0),0)/100)
  }
  function value(t:Task,key:string):string|number {
    if (key==='assigned') return listAssignees(t,workspace.taskMeta[t.id]).join('、') || '未分配'
    if (key==='start') return day(t.start_date)
    if (key==='end') return day(t.end_date)
    if (key==='stage') return LIST_STAGES[boardStage(t,workspace.taskMeta,statusDate,progressMode,settings)]
    if (key==='budget') return budgets ? (budgets.get(t.id)??0)/100 : '—'
    if (key==='progress') return workspaceProgress(t,workspace.taskMeta,statusDate,progressMode,settings)+'%'
    const field=attributes.byKey.get(key)?.byTask.get(t.id)
    return field ? formatCustomValue(t.custom_values?.[field.id],field) : ''
  }
  async function download() {
    setExporting(true); setExportError('')
    try {
      const headers = [...(layout.grouped?['分组']:[]),'任务名称',...columns.map(c=>c.key==='budget'?'预算（元）':c.label)]
      const rows = groups.flatMap(g=>g.tasks.map(t=>[...(layout.grouped?[g.label]:[]),t.name,...columns.map(c=>value(t,c.key))]))
      await exportWorkspaceTable('任务列表',headers,rows)
    } catch { setExportError('导出失败，请重试') } finally { setExporting(false) }
  }
  function beginAdd(target:AddTarget) { setName('');setAdding(target) }
  function create() {
    if (!name.trim() || !adding || disabled) return
    createTask(name,adding)
    setAdding(null);setCollapsed(new Set());setLimit(n=>Math.max(n,tasks.length+1))
  }
  function cell(t:Task,key:string) {
    const canChange = !disabled && !shared && savedIds.has(t.id)
    if (key==='stage') {
      const stage=boardStage(t,workspace.taskMeta,statusDate,progressMode,settings)
      const waiting = workspace.taskMeta[t.id]?.waitingFor
      return <label data-stage={waiting ? 'blocked' : stage} className={'list-stage stage-'+(waiting ? 'waiting' : stage)} title={waiting ? '等待前置「'+waiting.join('、')+'」' : progressMode==='auto' && statusDate && t.end_date ? '完成状态由状态日期决定。延期请在「状态日期版本」中填写剩余工期。' : undefined}><span aria-hidden="true">●</span>{waiting ? '等待前置' : LIST_STAGES[stage]}
        <select aria-label={t.name+'的流程状态'} disabled={!canChange||previewMode||!!waiting} value={stage}
          onChange={e=>void onSave({action:'task',taskId:t.id,patch:{stage:e.target.value as BoardStage}})}>
          {Object.entries(LIST_STAGES).map(([id,label])=><option key={id} value={id} disabled={!acceptsStage(t,id as BoardStage,statusDate,progressMode)}>{label}</option>)}</select></label>
    }
    if (key==='assigned') return <button className="list-assigned" title={'分配人员 · '+t.name} disabled={!canChange}
      onClick={e=>onAllocate(t,e.currentTarget)}><TaskOwnerLabel names={listAssignees(t,workspace.taskMeta[t.id]).join('、')}/></button>
    if (key==='budget') return manualBudget && savedIds.has(t.id) && !budgetPending
      ? <BudgetCell task={t} cents={workspace.taskMeta[t.id]?.budgetCents} disabled={!canChange}
        save={budgetCents => onSave({action:'task',taskId:t.id,patch:{budgetCents}})} />
      : <span title={budgetPending ? '请先保存项目设置' : manualBudget ? '请先保存新任务' : '根据资源分配与费率计算'}>{amount([t])}</span>
    const column=attributes.byKey.get(key)
    const field=column?.byTask.get(t.id)
    if (field) return <button className="list-attribute-value" aria-label={t.name+'的'+field.name} onClick={()=>openFields(t,{mode:'values',field})}>
      {formatCustomValue(t.custom_values?.[field.id],field)||'未填写'}</button>
    if(column && editFields && !disabled && canAddListField(taskCustomFields(t,legacyFields),column.definition))
      return <button className="list-attribute-value list-field-missing" aria-label={'为'+t.name+'添加'+column.label}
        onClick={()=>openFields(t,{mode:'reuse',field:column.definition})}>＋ 填写</button>
    return value(t,key) || '—'
  }
  const remaining = groups.reduce((n,g)=>n+(layout.grouped && collapsed.has(g.key)?0:g.tasks.length),0)
  let slots=limit
  return <section className="project-task-list" aria-label="任务列表">
    {previewMode && <div className="view-note" role="status">正在预览进度模式。点击顶部「保存」后即可修改流程状态。</div>}
    <div className="task-list-toolbar">
      {!historical && <><button title="撤销计划更改" aria-label="撤销计划更改" disabled={disabled||!history.past.length} onClick={()=>dispatch(undoDraft())}><WorkspaceIcon name="undo" size={16} /></button>
        <button title="重做计划更改" aria-label="重做计划更改" disabled={disabled||!history.future.length} onClick={()=>dispatch(redoDraft())}><WorkspaceIcon name="redo" size={16} /></button></>}
      {!disabled && <button className="list-add-action" onClick={()=>beginAdd({})}>＋ 添加任务</button>}
      <label><span>列表格式</span> <select aria-label="列表格式" value={layout.grouped?'grouped':'flat'} onChange={e=>configure({grouped:e.target.value==='grouped'})}><option value="grouped">分组列表</option><option value="flat">平铺列表</option></select></label>
      {layout.grouped && <label><span>分组依据</span> <select aria-label="分组依据" value={layout.group} onChange={e=>configure({group:e.target.value as ListGroup})}><option value="stage">状态</option><option value="assigned">已分配</option><option value="type">任务类型</option></select></label>}
      <select aria-label="任务列表排序" value={layout.sort} onChange={e=>configure({sort:e.target.value as ListSort})}><option value="order">任务顺序</option><option value="name">名称</option><option value="end">完成日期</option><option value="progress">完成进度</option></select>
      <button aria-label="反转排序" aria-pressed={layout.reverse} onClick={()=>configure({reverse:!layout.reverse})}>{layout.reverse?'↓':'↑'}</button>
      <span className="list-toolbar-space"/>
      <TaskColumnMenu initialOpen={initialFieldsOpen} triggerLabel="自定义字段" columns={attributeChoices} selected={selectedKeys}
        onChange={showColumns} fieldActions={close=><div className="list-field-actions">
          <select aria-label="选择要管理字段的任务" value={active?.id??''} disabled={!tasks.length}
            onChange={e=>dispatch(setSelectedIds([e.target.value]))}>
            <option value="" disabled>{tasks.length?'选择任务…':'没有可选任务'}</option>
            {tasks.map(t=><option key={t.id} value={t.id}>
              {[t.task_code,t.parent_id && taskNames.get(t.parent_id),t.name].filter(Boolean).join(' / ')}
            </option>)}
          </select>
          <button type="button" disabled={!active} onClick={()=>{if(active){close();openFields(active)}}}>
            {disabled||!editFields?'查看字段':'填写与管理'}</button>
          {!editFields&&<small>编辑自定义字段需开通 Advanced</small>}
          {editFields&&!disabled && <button type="button" disabled={!active} onClick={()=>{if(active){close();openFields(active,{mode:'add'})}}}>＋ 新增字段</button>}
        </div>}/>
      {filter}
      <button disabled={!tasks.length||exporting||(showLiveBudget&&!budgets&&!resource.error)} onClick={()=>void download()} className="list-export"><WorkspaceIcon name="export" size={15}/>导出</button>
      <TaskColumnMenu triggerLabel="视图" columns={available} selected={selectedKeys} onChange={showColumns}/>
    </div>
    {manualBudget && <div className="view-note">{budgetPending ? '保存项目设置后，即可在预算列输入金额。' :
      '手动预算 · 点击金额修改，按回车或移开焦点保存，按 Esc 取消。'}</div>}
    {exportError&&<div role="alert">{exportError}</div>}
    {resource.error && <div role="alert" className="view-note">预算暂不可用 <button onClick={resource.reload}>重新加载</button></div>}
    {adding && <form className="list-new-task" onSubmit={e=>{e.preventDefault();create()}}>
      <label>{adding.stage ? LIST_STAGES[adding.stage]+' · ' : ''}{adding.milestone?'里程碑名称':'任务名称'} <input autoFocus required maxLength={255} value={name} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setAdding(null)}}/></label>
      <button disabled={!name.trim()||disabled}>添加到计划</button><button type="button" onClick={()=>setAdding(null)}>取消</button></form>}
    <div className="list-table-scroll"><table className="grouped-task-table" style={{minWidth:250+columns.length*116+40}}>
      <colgroup><col className="list-name-col"/>{columns.map(c=><col className="list-data-col" key={c.key}/>)}<col className="list-action-col"/></colgroup>
      <thead><tr><th scope="col" aria-sort={layout.sort==='name'?(layout.reverse?'descending':'ascending'):'none'}>
        <button type="button" className="list-name-sort" aria-label="按任务名称排序"
          onClick={()=>configure({sort:'name',reverse:layout.sort==='name'&&!layout.reverse})}>
          任务名称 <span aria-hidden="true">{layout.sort==='name'&&layout.reverse?'↓':'↑'}</span>
        </button></th>{columns.map(c=><th scope="col" data-column={c.key} key={c.key}>{c.label}
        <button className="list-hide-column" aria-label={'隐藏'+c.label} onClick={()=>showColumns(selectedKeys.filter(k=>k!==c.key))}>×</button></th>)}
        <th><TaskColumnMenu columns={available} selected={selectedKeys} onChange={showColumns}/></th></tr></thead>
      <tbody><tr className="list-total"><th scope="row">所有任务 <small>{tasks.length}</small></th>
        {columns.map(c=><td key={c.key} data-column={c.key}>{c.key==='budget'&&<><small>总计 </small>{amount(tasks)}</>}</td>)}<td/></tr>
      {groups.map(g=>{
        const hidden=layout.grouped&&collapsed.has(g.key)
        const shown=hidden?[]:g.tasks.slice(0,slots)
        slots-=shown.length
        const by=layout.grouped?layout.group:null
        const stage=by==='stage'?g.key as BoardStage:undefined
        const allowed=!disabled && !(by==='assigned'&&g.key!=='[]') &&
          !(stage && (shared || (progressMode==='auto' && statusDate && finishedStage(stage))))
        const kind=by==='type'?(g.key==='milestone'?'milestone':'task'):'both'
        return <Fragment key={g.key}>{layout.grouped && <tr className="list-group" data-list-group={g.key}><th scope="row">
          <button aria-expanded={!hidden} aria-label={(hidden?'展开':'收起')+g.label} onClick={()=>setCollapsed(prev=>{const next=new Set(prev);if(hidden)next.delete(g.key);else next.add(g.key);return next})}>{hidden?'▸':'▾'}</button>
          <span data-stage={layout.group==='stage'?g.key:undefined} className={layout.group==='stage'?'list-stage stage-'+g.key:'list-group-name'}>{stage&&<span aria-hidden="true">●</span>}{g.label}</span> <small>{g.tasks.length}</small>
          {allowed && <button aria-label={'在'+g.label+(g.label.endsWith('中')?'':'中')+'添加任务'} onClick={()=>beginAdd(layout.group==='stage'?{stage:g.key as BoardStage}:{milestone:g.key==='milestone'})}>＋</button>}
        </th>{columns.map(c=><td key={c.key} data-column={c.key}>{c.key==='budget'&&amount(g.tasks)}</td>)}<td/></tr>}
          {shown.map(t=>{
            const location = locations.get(t.id)
            const label = location ? '#' + location.outline + (location.path ? ' · ' + location.path : '') : '定位'
            return <tr key={t.id} data-list-task={t.id} className={selected.includes(t.id)?'list-selected':''} onClick={()=>dispatch(setSelectedIds([t.id]))}>
            <td><div className="list-task-cell">
              <button type="button" className="list-task-name" title={t.name} onClick={()=>onTask(t.id)}><i className={t.is_milestone?'list-milestone-icon':'list-task-icon'} aria-hidden="true"/>{t.name}</button>
              <button type="button" className="list-task-locate" title={'在甘特图中定位 · '+label}
                aria-label={'在甘特图中定位 '+label+' '+t.name} onClick={e=>{e.stopPropagation();onLocate(t.id)}}>
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                  <circle cx="8" cy="8" r="5"/><circle cx="8" cy="8" r="1.2"/><path d="M8 0v4m0 8v4M0 8h4m8 0h4"/>
                </svg><span>{label}</span>
              </button>
            </div></td>
            {columns.map(c=><td key={c.key} data-column={c.key}>{cell(t,c.key)}</td>)}
            <td><label className="list-actions">⋯<select aria-label={t.name+'的操作'} value="" onChange={e=>{
              if(e.target.value==='locate')onLocate(t.id)
              else if(e.target.value==='edit')onTask(t.id)
              else if(e.target.value==='custom')openFields(t)
            }}><option value="" disabled>任务操作</option><option value="edit">任务详情</option><option value="custom">自定义字段</option><option value="locate">在甘特图中定位</option></select></label></td>
          </tr>})}
          {allowed && !hidden && shown.length===g.tasks.length && <tr data-list-footer={g.key} className="list-footer">
            <td colSpan={columns.length+2}>
              <ListAddRow key={by??'all'} label={g.label} kind={kind} add={(newName,milestone)=>{
                createTask(newName,{milestone,stage})
                setLimit(n=>Math.max(n,tasks.length+1))
              }}/>
            </td></tr>}
        </Fragment>
      })}</tbody></table></div>
    {!tasks.length&&<p className="workspace-empty">没有匹配的任务</p>}
    {!tasks.length&&!disabled&&<ListAddRow label="所有任务" kind="both" add={(newName,milestone)=>createTask(newName,{milestone})}/>}
    {remaining>limit&&<button className="list-load-more" onClick={()=>setLimit(n=>n+100)}>再显示 {Math.min(remaining-limit,100)} 项任务</button>}
    {targetTask && fieldTarget && !historical && <EditTaskModal key={targetTask.id} taskId={targetTask.id} projectId={projectId}
      fieldRequest={fieldTarget.request} onFieldsSaved={showNewFields} onClose={()=>setFieldTarget(null)}/>}
  </section>
}

function BudgetCell({ task, cents, disabled, save }: {
  task: Task; cents?: number | null; disabled: boolean; save: (amount: number | null) => Promise<boolean>
}) {
  const [value, setValue] = useState<string | null>(null)
  const [error, setError] = useState('')
  const editing = useRef(false)
  const label = task.name + '的预算'
  const cancel = () => { editing.current = false; setValue(null); setError('') }
  const commit = async () => {
    if (disabled || !editing.current || value === null) return
    editing.current = false
    try {
      const amount = parseBudgetCents(value)
      if (amount === (cents ?? null) || await save(amount)) { cancel(); return }
      setError('保存失败，请重试')
    } catch (e) { setError((e as Error).message) }
    editing.current = true
  }
  if (value == null) return <button type="button" disabled={disabled} className="list-budget-amount"
    aria-label={label} title="修改预算（元）" onClick={() => {
      editing.current = true
      setValue(cents == null ? '' : (cents / 100).toFixed(2))
    }}>{currency.format((cents ?? 0) / 100)}</button>
  return <>
    <input autoFocus inputMode="decimal" className="list-budget-input" aria-label={label + '（元）'}
      value={value} disabled={disabled} aria-invalid={!!error} placeholder="0.00"
      onChange={e => { setValue(e.target.value); setError('') }} onFocus={e => e.currentTarget.select()}
      onBlur={() => void commit()} onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void commit() }
      }} />
    {error && <span role="alert" className="list-budget-error">{error}</span>}
  </>
}
