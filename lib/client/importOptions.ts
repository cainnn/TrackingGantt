import { type ImportDirectory, type ImportTask, type ParseResult, type ResourceTarget, wallMinutes, shiftWallTime } from '../importPlan'
import { splitAssignments } from './importColumns'

export type ResourceMap = Map<string,string>
export function namesOf(t:ImportTask) {
  return t.assignmentNames ?? splitAssignments(t.assignee)
}
export function resourceRows(tasks:ImportTask[]) {
  const counts = new Map<string,number>()
  for (const t of tasks) for (const name of namesOf(t)) counts.set(name,(counts.get(name) ?? 0)+1)
  return [...counts].map(([name,count])=>({name,count}))
}
export function defaultResourceMap(tasks:ImportTask[],directory:ImportDirectory,create:boolean) {
  const byName = new Map<string,{linked:boolean,choice:string}>()
  for (const r of directory.resources) {
    const key=r.name.toLowerCase()
    const current=byName.get(key)
    if (!current || r.linked && !current.linked) byName.set(key,{linked:r.linked,choice:'resource:'+r.id})
    else if (current.linked===r.linked) current.choice='skip'
  }
  const result: ResourceMap = new Map()
  for (const {name} of resourceRows(tasks)) result.set(name,byName.get(name.toLowerCase())?.choice ?? (create ? 'new' : 'skip'))
  return result
}

export function configurePlan(plan:ParseResult, directory:ImportDirectory, matches:ResourceMap,
  milestones:Set<string>, hasAssignments:boolean): ParseResult {
  const members=new Map(directory.members.map(m=>[m.id,m.username]))
  const resources=new Map(directory.resources.map(r=>[r.id,r.name]))
  const tasks=plan.tasks.map(t=>{
    const {assignmentNames:_,...copy} = t
    if (milestones.has(t.task_code)) {
      copy.is_milestone=true
      copy.end_date=copy.start_date
      copy.duration=0
    } else copy.is_milestone=false
    if (hasAssignments) {
      const targets:ResourceTarget[] = [], labels:string[]=[]
      for (const name of namesOf(t)) {
        const key=matches.get(name)
        if (!key || key==='skip') continue
        const [kind,id]=key.split(':')
        const display = kind==='member' ? members.get(id) : kind==='resource' ? resources.get(id) : name
        if (!display || !['member','resource','new'].includes(kind)) throw new Error('资源已变更，请重新匹配')
        labels.push(display)
        targets.push(kind==='new' ? {kind,name} : {kind:kind==='member'?'member':'resource',id})
      }
      const label=[...new Set(labels)].join('、')
      // The legacy single-name column is limited to 100 characters. Structured assignments always keep every match.
      copy.assignee=label.length<=100 ? label || null : labels[0]
      copy.imported={...t.imported,assignments:targets}
    }
    return copy
  })
  return { tasks, dependencies:plan.dependencies, customFields:plan.customFields,
    projectLines:plan.projectLines, statusDate:plan.statusDate }
}

export function offHourCount(plan:ParseResult) {
  const partial=(s?:string|null)=>!!s && wallMinutes(s)%60!==0
  return plan.tasks.filter(t=>[t.start_date,t.end_date,t.constraint_date,t.deadline,t.baseline_end_date].some(partial) ||
    (t.duration ?? 0)%60!==0).length + plan.dependencies.filter(d=>d.lag%60).length + Number(partial(plan.statusDate))
}

// MS Project may contain partial hours. This conversion requires the user's explicit consent.
export function alignedToHours(plan:ParseResult):ParseResult {
  function date(value:string|null|undefined,up=false) {
    if (!value || wallMinutes(value)%60===0) return value ?? null
    return shiftWallTime(value,(up ? 60 : 0) - wallMinutes(value)%60)
  }
  return {...plan, statusDate:date(plan.statusDate),
    tasks:plan.tasks.map(t=>({...t, start_date:date(t.start_date),end_date:date(t.end_date,!t.is_milestone),
      constraint_date:date(t.constraint_date),deadline:date(t.deadline,true),baseline_end_date:date(t.baseline_end_date,true),
      duration:t.duration==null ? null : Math.ceil(t.duration/60)*60})),
    dependencies:plan.dependencies.map(d=>({...d,lag:Math.sign(d.lag)*Math.round(Math.abs(d.lag)/60)*60}))}
}
