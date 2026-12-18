import type {Project, Task} from '../types'
import type {ProjectRight} from './projectRights'
import type {PersonAllocation,Resource,TaskMeta} from './projectWorkspace'
import {boardStage,finishedStage} from './projectWorkspace'
import {progressDate} from './projectProgress'
import {isHourlyProject} from './projectPrecision'
import {activeScheduleTasks} from './scheduleAnalysis'
import {automaticSplit} from './resourceWorkload'
import {mergeDailyHours, validateDailyHours, type Availability} from './workloadCalendar'
import {validMemberHours} from './projectEnrollment'

export const migrationLabels = {
  handoff:'移交项目', invite:'邀请接管', profile:'修改资料', tasks:'转移任务',
  merge:'合并账号', disable:'停用账号', enable:'恢复账号', cancel:'撤销交接',
} as const
export const policyLabels = {
  revoke:'撤销原账号的项目访问',keep:'保留原账号的项目访问',disable:'停用原账号并撤销项目访问',
} as const
export type Policy = keyof typeof policyLabels
export type Operation = keyof typeof migrationLabels
export type Identity = {id:string;username:string;displayName:string|null;email:string}
export type AccountRow = Identity & {
  role:string;team_role?:string|null;pending?:boolean;firstLogin?:boolean;disabled?:boolean;mergedInto?:string|null;created_at:string
}
export type Profile = Omit<Identity,'id'>
export type TransferRequest = {
  source:string;operation:Operation;project?:string;target?:string;profile?:Profile;policy?:Policy;taskIds?:string[]
}
export type AllocationTask = {id:string;name:string;hours:number}
export type Membership = {mode:'view'|'edit';right:ProjectRight|null;manager:boolean}
export type ProjectInventory = {
  id:string;name:string;owner:boolean;access:Membership|null;taskCount:number;unlinked:number
  transferable:AllocationTask[];hours:number;assigned:number;loggedMinutes:number;entries:number
  pending?:{email:string;expires:string;sent:boolean;policy:Policy;username:string;displayName:string|null}
}
export type MigrationDetails = {
  source:Identity;teamCount:number;otherProjects:number;isOwner:boolean;projects:ProjectInventory[]
  history:{id:string;operation:Operation;actor:string;summary:string;created:string}[]
}
export type MigrationEffect = {
  id:string;name:string;oldRight:string;targetRight:string;ownership:boolean
  moved:number;hours:number;kept:number;loggedMinutes:number;combined:number
}
export type MigrationPreview = {
  proof:string;summary:string;notes:string[];effects:MigrationEffect[];operation:Operation
  source:Identity;recipient?:Profile;receipt?:import('./projectEnrollment').EnrollmentResult
}
type Schedule = Pick<Project,'time_granularity'|'status_date'|'progress_mode'|'project_settings'>

// Only an explicit allocation is a link to an account. Reusing an old label,
// a virtual-resource name or a typed assignee must not grant project access.
export function inspectAllocations(source:string, tasks:Task[], meta:Record<string,TaskMeta>,
  project:Schedule, waiting?:ReadonlySet<string>) {
  const active = new Set(activeScheduleTasks(tasks).map(t=>t.id))
  const parents = new Set(tasks.filter(t=>!t.is_deleted).map(t=>t.parent_id))
  const cutoff=progressDate(project.status_date,isHourlyProject(project.time_granularity))
  const transferable:AllocationTask[]=[]
  let assigned=0,unlinked=0,hundredths=0,taskCount=0
  for(const t of tasks) {
    if(t.is_deleted)continue
    taskCount++
    const entry=meta[t.id]
    if(!entry?.people && t.assignee?.trim() && !parents.has(t.id))unlinked++
    const from=entry?.people?.find(person=>person.userId===source)
    if(!from)continue
    assigned++
    if(!active.has(t.id)||parents.has(t.id))continue
    const blocked=project.progress_mode==='auto'&&waiting?.has(t.id)
    if(!blocked && finishedStage(boardStage(t,meta,cutoff,project.progress_mode,project.project_settings)))continue
    transferable.push({id:t.id,name:t.name,hours:from.hours})
    hundredths+=Math.round(from.hours*100)
  }
  return {transferable,hours:hundredths/100,unlinked,assigned,taskCount}
}

export type AllocationMember = {id:string;username:string;displayName?:string|null;calendar?:Availability|null}
export function transferAllocation(task:Task, people:PersonAllocation[], source:AllocationMember, target:AllocationMember,
  resources:Resource[], settings:Project['project_settings']) {
  const from=people.find(p=>p.userId===source.id)
  const prior=people.find(p=>p.userId===target.id)
  if(!from || source.id===target.id || new Set(people.map(p=>p.userId)).size!==people.length)
    throw new Error('原分配已变更或存在重复成员，请重新核对')
  if(!validMemberHours(from.hours) || (prior&&!validMemberHours(prior.hours)))throw new Error('已有工时无效')
  if(!prior){
    const transfer={...from,userId:target.id,username:target.username}
    if(target.displayName)transfer.displayName=target.displayName
    else delete transfer.displayName
    return people.map(p=>p===from?transfer:p)
  }
  const hours=(Math.round(from.hours*100)+Math.round(prior.hours*100))/100
  const cost = (prior.convertedCostCents??0)+(from.convertedCostCents??0)
  if(!validMemberHours(hours)||!Number.isSafeInteger(cost)||cost<0)throw new Error('合并后的工时或成本超出上限')
  const combined:PersonAllocation={userId:target.id,username:target.username,hours}
  if(target.displayName)combined.displayName=target.displayName
  if(prior.unestimated&&from.unestimated)combined.unestimated=true
  if(prior.convertedCostCents!=null||from.convertedCostCents!=null)combined.convertedCostCents=cost
  // A manual split cannot be silently dropped. Materialize the other side's
  // automatic distribution before addition, then validate daily and total limits.
  if(from.dailyHours||prior.dailyHours){
    const split=(p:PersonAllocation,m:AllocationMember)=>{
      if(p.dailyHours)return validateDailyHours(p.dailyHours,p.hours,task)
      const resource=resources.find(r=>r.name===m.username)??{name:m.username,hoursPerDay:8,...m.calendar}
      return automaticSplit(task,resource,p.hours,settings)
    }
    const merged=mergeDailyHours(split(from,source),split(prior,target))
    if(!merged)throw new Error('不能合并逐日工时，请先核对任务排期')
    combined.dailyHours=validateDailyHours(merged,hours,task)
  }
  return people.filter(p=>p!==from).map(p=>p===prior?combined:p)
}

export function memberAfterMerge(owner:boolean,original:Membership|null,current:Membership|null):Membership|null {
  if(owner)return {mode:'edit',right:'admin',manager:!!current?.manager||!!original?.manager}
  // Existing access on the recipient is authoritative. Never union two grants
  // into a more powerful role, especially when either identity was limited.
  return current??original
}
