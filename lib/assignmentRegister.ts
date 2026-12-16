import type { Project, Task } from '../types'
import { assignedNames, boardStage, finishedStage, TASK_PRIORITIES, workspaceProgress, type TaskMeta } from './projectWorkspace'
import { buildTaskOutline } from './taskOutline'
import { leafTasks } from './workloadDays'
import { LIST_STAGES } from './projectTaskList'
import { isHourlyProject } from './projectPrecision'
import { progressDate } from './projectProgress'
import { projectSettings, DURATION_STEPS } from './projectSettings'
import { durationValue } from './workCalendar'
import { overdueTaskIds } from './workspaceFilters'
import { canAdjustAssignedDuration, explicitlyAssigned } from './projectRights'

export type RegisterTask = Task & {outline?:string}
export type RegisterProject = Pick<Project,'id'|'name'|'status_date'|'time_granularity'|'progress_mode'|'project_settings'|'project_right'|'project_access'>

export function assignmentRows(tasks:RegisterTask[], projects:RegisterProject[], meta:Record<string,TaskMeta>,
  userId:string, writable:boolean, now:string) {
  const map=new Map(projects.map(p=>[p.id,p]))
  const byProject=new Map<string,RegisterTask[]>()
  for (const t of tasks) if (!t.is_deleted) {
    if (!byProject.has(t.project_id)) byProject.set(t.project_id,[])
    byProject.get(t.project_id)!.push(t)
  }
  return [...byProject.entries()].flatMap(([id,items])=>{
    const p=map.get(id)
    if (!p) return []
    const mode=p.progress_mode??'auto',hourly=isHourlyProject(p.time_granularity)
    const cutoff=progressDate(p.status_date,hourly)
    const settings=projectSettings(p.project_settings,hourly)
    const overdue=overdueTaskIds(items,meta,mode==='manual'?progressDate(now,hourly):cutoff,mode,p.project_settings)
    const outline=items.some(t=>!t.outline)?buildTaskOutline(items).numbers:null
    const leaves: RegisterTask[]=leafTasks(items)
    return leaves.map(item=>{
      const t=item.outline?item:{...item,outline:outline?.get(item.id)}
      const entry=meta[t.id]
      const stage=boardStage(t,meta,cutoff,mode,p.project_settings)
      const waiting=mode==='auto'&&!!entry?.waitingFor?.length
      const assignee=assignedNames(t,entry).join('、')||'未分配'
      const amount=durationValue(t,settings)
      function format(value:string|null) {
        if (!value) return ''
        const time=value.slice(11,16)
        return value.slice(0,hourly||(time&&time!=='00:00')?16:10).replace('T',' ')
      }
      return {
        t,p,hourly,stage,assignee,waiting,cutoff,overdue:overdue.has(t.id),finished:finishedStage(stage),
        start:format(t.start_date),end:format(t.end_date),priority:TASK_PRIORITIES[entry?.priority??'normal'],
        label:waiting?'等待前置':LIST_STAGES[stage],duration:amount?amount+' '+DURATION_STEPS[settings.durationStep]:'—',
        progress:workspaceProgress(t,meta,cutoff,mode,p.project_settings),
        adjustable:writable&&mode==='auto'&&!t.inactive&&!t.is_milestone&&!!t.start_date&&!!t.end_date&&
          canAdjustAssignedDuration(p,explicitlyAssigned(entry,userId)),
      }
    })
  })
}
export type AssignmentRow = ReturnType<typeof assignmentRows>[number]
export const assignmentGroups = {project:'按项目',stage:'按状态',person:'按分配人员',priority:'按优先级',wbs:'WBS 层级编号',flat:'不分组'}
export type GroupBy = keyof typeof assignmentGroups
export const assignmentSorts = {start:'开始日期',end:'结束日期',name:'任务名称',project:'项目',person:'已分配',stage:'状态',progress:'完成比例'}
export type SortBy = keyof typeof assignmentSorts

export function arrangeAssignments(rows:AssignmentRow[], group:GroupBy, sort:SortBy, descending:boolean) {
  const label=(r:AssignmentRow)=>group==='project'||group==='wbs'?r.p.name:group==='stage'?r.label:
    group==='person'?r.assignee:group==='priority'?r.priority:''
  const key=(r:AssignmentRow)=>group==='project'||group==='wbs'?r.p.id:label(r)
  const value=(r:AssignmentRow)=>sort==='project'?r.p.name:sort==='name'?r.t.name:sort==='person'?r.assignee:
    sort==='stage'?r.label:sort==='progress'?String(r.progress):r[sort]
  const collator=new Intl.Collator('zh-CN',{numeric:true})
  const counts=new Map<string,number>()
  for (const row of rows) counts.set(key(row),(counts.get(key(row))??0)+1)
  return rows.map(row=>({...row,groupKey:key(row),groupName:label(row),groupCount:counts.get(key(row))!})).sort((a,b)=>{
    const order=collator.compare(a.groupName,b.groupName)||a.groupKey.localeCompare(b.groupKey)
    if (order) return order
    if (group==='wbs') return collator.compare(a.t.outline??'',b.t.outline??'')
    const left=value(a),right=value(b)
    if (!left||!right) return Number(!left)-Number(!right)
    return (descending?-1:1)*collator.compare(left,right)
  })
}
