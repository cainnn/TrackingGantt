import type { Task, Dependency } from '../types'
import type { ParseResult } from './importPlan'
import { getPlanScheduleIssues } from './planScheduleValidation'
import { runFullCascade } from './clientScheduling'
import { hasSubdayTiming } from './importPlan'

/** Codes serve as stable IDs until insertion. */
function scheduleInput(plan:ParseResult) {
  const rows:Task[]=plan.tasks.map((t,i)=>({...t,id:t.task_code,project_id:'import',
    parent_id:t.parent_task_code || null,order_index:i,percent_done:t.percent_done ?? 0,
    duration_unit:'minute',is_deleted:false,deleted_at:null,created_at:'',updated_at:''}))
  const links:Dependency[]=plan.dependencies.map((d,i)=>({...d,id:String(i),project_id:'import',
    from_task_id:d.from_task_code,to_task_id:d.to_task_code}))
  return {rows,links}
}

/** Check the file with the same rules as the editor. */
export function importScheduleIssues(plan:ParseResult) {
  const {rows,links}=scheduleInput(plan)
  return getPlanScheduleIssues(rows,links,{includeAlignment:false}).filter(x=>x.severity==='error')
}

/** Only for a validated task list without mapped start or end dates. Never shift supplied dates. */
export function scheduleUndatedRows(plan:ParseResult) {
  const {rows,links}=scheduleInput(plan)
  const byCode=new Map(plan.tasks.map(t=>[t.task_code,t]))
  const updates=runFullCascade(rows,links,{isMinute:hasSubdayTiming(plan)})
  for (const t of updates) {
    const source=byCode.get(t.id)!
    source.start_date=t.start_date
    source.end_date=t.end_date
    source.duration=t.duration
  }
}
