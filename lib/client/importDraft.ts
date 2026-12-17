import type { Dependency, Project, Task } from '../../types'
import { uuid } from '../uuid'
import { mergeTaskAttributes } from '../taskCustomFields'
import { shiftWallTime, validateImportData, type ImportTask, type ParseResult } from '../importPlan'

/** The confirmation table and the draft must agree on a partial schedule update.
 * In particular, fallback dates generated for new rows must not replace a matched task's dates. */
export function resolveImportRow(t:ImportTask, old:Task|undefined, mapped?:string[]):ImportTask {
  if (!old || !mapped) return t
  const has=(...keys:string[])=>keys.some(k=>mapped.includes(k))
  let {start_date,end_date,duration,is_milestone}=t
  const both=has('start') && has('end')
  if (!has('milestone','duration') && !is_milestone)
    is_milestone=old.is_milestone && (!both || duration===0)
  if (is_milestone) duration=0
  else if (!both && !has('duration')) duration=old.duration ?? duration
  if (!has('start','end','duration') && !t.is_milestone) {
    start_date=old.start_date
    end_date=old.end_date
    duration=old.duration
  } else if (!both) {
    if (has('end') && end_date) start_date=shiftWallTime(end_date,-(duration ?? 0))
    else {
      if (!has('start') && old.start_date) start_date=old.start_date
      if (start_date) end_date=shiftWallTime(start_date,duration ?? 0)
    }
  }
  return {
    ...t,start_date,end_date,duration,is_milestone,
    assignee:t.assignee || old.assignee,
    percent_done:t.percent_done ?? old.percent_done,
    auto_schedule:has('auto') ? t.auto_schedule : old.auto_schedule ?? true,
    constraint_type:has('constraint') ? t.constraint_type : old.constraint_type,
    constraint_date:has('constraintDate') ? t.constraint_date : old.constraint_date,
    deadline:has('deadline') ? t.deadline : old.deadline,
    inactive:has('inactive') ? t.inactive : old.inactive,
  }
}

/** Construct the entire next plan before dispatching any draft changes. */
export function buildImportDraft(project:Project, tasks:Task[], dependencies:Dependency[], plan:ParseResult,
  mode:'merge'|'replace', mapped?:string[]) {
  const [invalid]=validateImportData(plan.tasks,plan.dependencies)
  if (invalid || !plan.tasks.length) throw new Error(invalid?.message ?? '文件没有可导入的任务')
  const keep=mode==='merge' ? tasks.filter(t=>!t.is_deleted) : []
  const byCode=new Map(keep.map(t=>[t.task_code,t]))
  const used=new Set(byCode.keys())
  const has=(...keys:string[])=>!mapped || keys.some(k=>mapped.includes(k))
  const keyed=has('code','wbs')
  const ids=new Map<string,string>()
  let serial=1
  const newCode=()=>{
    let code=''
    do { code='T-'+String(serial++).padStart(3,'0') } while (used.has(code))
    used.add(code)
    return code
  }
  for (const t of plan.tasks) ids.set(t.task_code,(keyed && byCode.get(t.task_code)?.id) || uuid())
  const stamp=new Date().toISOString()
  let order=keep.reduce((n,t)=>Math.max(n,t.order_index),-1)
  const incoming=plan.tasks.map((source):Task=>{
    const old=keyed ? byCode.get(source.task_code) : undefined
    const t=resolveImportRow(source,old,mapped)
    const parent=t.parent_task_code ? ids.get(t.parent_task_code)! : null
    const attrs=mergeTaskAttributes(t,old,project.custom_fields ?? [])
    const previous=old?.imported
    // Skipping every resource (or mapping an empty cell) should never erase
    // allocations already on a matched task, including an unsaved prior import.
    let details=t.imported
    if (old && details?.assignments?.length===0) details=details.meta ? {meta:details.meta} : undefined
    const imported=previous && details ? {...previous,...details,meta:{...previous.meta,...details.meta}} : details ?? previous
    return {
      id:ids.get(t.task_code)!,project_id:project.id,task_code:keyed || mode==='replace' ? t.task_code : newCode(),
      name:t.name,parent_id:has('wbs','parent','level') ? parent : old?.parent_id ?? null,
      assignee:details?.assignments || t.assignee ? t.assignee : old?.assignee ?? null,
      start_date:t.start_date,end_date:t.end_date,duration:t.duration ?? 0,duration_unit:'minute',
      percent_done:t.percent_done ?? old?.percent_done ?? 0,
      is_milestone:t.is_milestone,
      auto_schedule:t.auto_schedule,
      note:has('note') ? t.note : old?.note ?? null, ...attrs, order_index:old?.order_index ?? ++order,
      constraint_type:t.constraint_type ?? 'asap',
      constraint_date:t.constraint_date,
      deadline:t.deadline,
      status:t.status ?? old?.status ?? null,rollup:has('rollup') ? t.rollup ?? false : old?.rollup ?? false,
      inactive:t.inactive ?? false,
      project_boundary:has('boundary') ? t.project_boundary ?? 'ask' : old?.project_boundary ?? 'ask',
      baseline_end_date:has('baseline') ? t.baseline_end_date : old?.baseline_end_date,
      original_start_date:old?.original_start_date ?? null,original_end_date:old?.original_end_date ?? null,
      is_deleted:false,deleted_at:null,created_at:old?.created_at ?? stamp,updated_at:stamp,
      ...(imported ? {imported} : {}),
    }
  })
  const next=new Map(keep.map(t=>[t.id,t]))
  for (const t of incoming) next.set(t.id,t)
  const edges=new Map<string,Dependency>()
  if (mode==='merge') for (const d of dependencies) {
    if (next.has(d.from_task_id) && next.has(d.to_task_id)) edges.set(d.from_task_id+'>'+d.to_task_id,d)
  }
  for (const d of plan.dependencies) {
    const from=ids.get(d.from_task_code)!, to=ids.get(d.to_task_code)!, key=from+'>'+to
    edges.set(key,{id:edges.get(key)?.id ?? uuid(),project_id:project.id,from_task_id:from,to_task_id:to,
      type:d.type,lag:d.lag,active:d.active ?? true})
  }
  const nextTasks=[...next.values()], nextDeps=[...edges.values()]
  if (mode==='merge') {
    const code=(key:string)=>next.get(key)?.task_code ?? key
    const structural=validateImportData(nextTasks.map(t=>({...t,parent_task_code:t.parent_id?code(t.parent_id):'',auto_schedule:t.auto_schedule ?? true})),
      nextDeps.map(d=>({...d,from_task_code:code(d.from_task_id),to_task_code:code(d.to_task_id)})))
    const conflict=structural.find(e=>e.type.includes('dep') || e.type.includes('parent') || e.type==='invalid_code' || e.type==='date_range')
    if (conflict) throw new Error('无法合并，'+conflict.message)
  }
  return {tasks:nextTasks,dependencies:nextDeps,changed:incoming.map(t=>t.id)}
}
