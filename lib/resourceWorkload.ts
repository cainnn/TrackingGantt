import type {Task} from '../types'
import type {TaskMeta,Resource} from './projectWorkspace'
import type {VirtualAllocation} from './teamWorkspace'
import type {ProjectSettings} from './projectSettings'
import {allocationCalendar, capacityInSpan, capacityPerDay} from './effort'
import {calendarDay} from './workCalendar'
import {dayNumber,dayString,leafTasks,taskDays,workday,workingDays} from './workloadDays'
import {standardAvailability,usableDistribution,type LoadMember,type DailyHours,type Availability} from './workloadCalendar'

export interface LoadProject {
  id:string
  name:string
  members?:LoadMember[]
  resources?:Resource[]|null
  project_access?:'edit'|'view'
  project_settings?:ProjectSettings|null
  task_meta?:Record<string,TaskMeta>|null
}
export interface LoadCell {taskIds:string[]; hours:number; missingEstimates:number; missingIds?:string[]; capacity:number}
export interface TaskLoad {
  task:Task
  // undefined = no work that day. null = a scheduled task without an estimate.
  byDay:(number|null|undefined)[]
  total:number|null
  manual:boolean
  stale:boolean
}
export interface ProjectLoad {
  id:string; name:string; cells:LoadCell[]; tasks:TaskLoad[]; canAllocate:boolean
}
export type LoadKind='member'|'virtual'|'legacy'|'unassigned'
export interface PersonLoad {
  key:string; name:string; kind:LoadKind; cells:LoadCell[]; projects:ProjectLoad[]
  nearest?:number
}
export interface LoadInput {
  projects:LoadProject[]
  tasks:Task[]
  allocations?:VirtualAllocation[]
  start:number
  days:number
  scope:'workspace'|'project'|'legacy'
}
export const overCapacity=(cell:Pick<LoadCell,'hours'|'capacity'>)=>cell.hours-cell.capacity>1e-7

// Allocate against the full task interval before clipping to the requested range.
// Neither paging nor changing the day/week display may redistribute its hours.
export function assignedDays(task:Task,resource:Resource,hours:number|null,daily:DailyHours|undefined,
  settings:ProjectSettings|null|undefined,start:number,days:number):TaskLoad {
  const span=taskDays(task)
  const byDay:TaskLoad['byDay']=[]
  const fixed=settings?.workloadMode==='duration' && resource.name!=='未分配'
  const manual=!!daily&&!fixed&&usableDistribution(daily,hours,task)
  const result:TaskLoad={task,byDay,total:hours,manual,stale:!!daily&&!fixed&&!manual}
  if(!span)return result
  const first=Math.max(start,span.start), last=Math.min(start+days-1,span.end)
  if(first>last)return result
  if(manual) {
    for(const [date,value] of Object.entries(daily!)){
      const day=dayNumber(date)!
      if(day>=first && day<=last&&value>0)byDay[day-start]=value
    }
    return result
  }
  if(!settings){
    const count=workingDays(span.start,span.end,resource.workdays)
    for(let day=first;day<=last;day++){
      if(count&&!workday(day,resource.workdays))continue
      byDay[day-start]=hours===null ? null : hours/(count||span.end-span.start+1)
    }
    return result
  }
  const total=capacityInSpan(task,settings,resource)
  const effort=fixed?total:hours
  result.total=effort
  let prior=settings.workloadMode==='estimate' && first>span.start
    ?capacityInSpan({...task,end_date:dayString(first)},settings,resource):0
  for(let day=first;day<=last;day++){
    const today=total?capacityInSpan(task,settings,resource,day):0
    if(total && !today)continue
    if(effort===null)byDay[day-start]=null
    else if(!total)byDay[day-start]=effort/(span.end-span.start+1)
    else if(settings.workloadMode==='estimate'){
      const rest=Math.max(0,effort-prior)
      if(rest<1e-8 && effort>0)break
      byDay[day-start]=prior+today>=total-1e-8 ? rest : Math.min(today,rest)
      prior+=today
    }else byDay[day-start]=effort*today/total
  }
  return result
}

export function automaticSplit(task:Task,person:Resource,hours:number,settings?:ProjectSettings|null):DailyHours {
  const span=taskDays(task)
  if(!span||!hours)return {}
  const plan=assignedDays(task,person,hours,undefined,settings,span.start,span.end-span.start+1)
  const result:DailyHours={}
  let precise=0,rounded=0
  // Carry the rounding remainder, e.g. 1h / 3 = 0.33, 0.34, 0.33.
  plan.byDay.forEach((value,i)=>{
    if(!value)return
    precise+=value
    const next=Math.round(precise*100)
    if(next>rounded)result[dayString(span.start+i)]=(next-rounded)/100
    rounded=next
  })
  return result
}

const makeCells=(days:number,capacity:(i:number)=>number):LoadCell[]=>Array.from({length:days},(_,i)=>({
  hours:0,taskIds:[],capacity:capacity(i),missingEstimates:0,
}))
function add(cell:LoadCell,id:string,hours:number|null){
  cell.taskIds.push(id)
  if(hours===null){cell.missingEstimates++; (cell.missingIds??=[]).push(id)}
  else cell.hours+=hours
}
const zh=new Intl.Collator('zh-CN',{numeric:true})

// One row per workspace entity. A text-only assignment can never claim a
// member's identity, and a virtual resource can share a name with a real one.
export function resourceWorkload({projects,tasks,allocations=[],start,days,scope}:LoadInput):PersonLoad[] {
  const byProject=new Map<string,Task[]>(), byResourceProject=new Map<string,VirtualAllocation[]>()
  for(const task of leafTasks(tasks)){
    if(task.inactive)continue
    const group=byProject.get(task.project_id)
    if(group)group.push(task)
    else byProject.set(task.project_id,[task])
  }
  for(const a of allocations){
    if(a.kind!=='labor')continue
    const group=byResourceProject.get(a.project_id)
    if(group)group.push(a)
    else byResourceProject.set(a.project_id,[a])
  }
  const rows=new Map<string,PersonLoad>()
  // A project can retain historical assignments after membership is removed.
  // Use the current account name and calendar from any visible membership.
  const directory=new Map(projects.flatMap(p=>(p.members??[]).map(m=>[m.id,m] as const)))
  for(const project of projects) {
    const {id,project_settings:settings}=project
    const meta=project.task_meta??{}
    const people=new Map((project.members??[]).map(m=>[m.id,m]))
    const local=new Map((project.resources??[]).map(r=>[r.name,r]))
    const branches=new Map<string,{row:PersonLoad;group:ProjectLoad;person:Resource}>()
    function branch(kind:LoadKind,key:string,person:Resource,availability?:Availability) {
      const cached=branches.get(key)
      if(cached)return cached
      const name=person.name
      const calendar=settings&&allocationCalendar(settings,person)
      const capacity=settings?capacityPerDay(settings,person):person.hoursPerDay
      const cells=makeCells(days,i=>kind!=='unassigned' &&
        (calendar?calendarDay(calendar,start+i):workday(start+i,person.workdays)) ? capacity:0)
      const group:ProjectLoad={id,name:project.name,cells,tasks:[],canAllocate:project.project_access==='edit'}
      let row=rows.get(key)
      if(!row) {
        const summary=makeCells(days,i=>scope==='workspace'&&availability?
          (workday(start+i,availability.workdays)?availability.hoursPerDay:0):cells[i].capacity)
        row={key,name,kind,cells:summary,projects:[]}
        rows.set(key,row)
      }else if(scope==='legacy'){
        for(let i=0;i<days;i++)row.cells[i].capacity=Math.min(row.cells[i].capacity,cells[i].capacity)
      }
      row.projects.push(group)
      const pair={row,group,person}
      branches.set(key,pair)
      return pair
    }
    function assign(b:ReturnType<typeof branch>,task:Task,hours:number|null,split?:DailyHours) {
      const allocation=assignedDays(task,b.person,hours,split,settings,start,days)
      if(!allocation.byDay.length){
        const span=taskDays(task)
        if(span){
          // Keep a navigation hint for the current identity even when the
          // selected period has no work. Sparse splits may start months later.
          const candidates=allocation.manual?Object.keys(split!).map(date=>dayNumber(date)!):[span.start]
          for(const day of candidates){
            if(b.row.nearest===undefined||Math.abs(day-start)<Math.abs(b.row.nearest-start))b.row.nearest=day
          }
          return
        }
      }
      b.group.tasks.push(allocation)
      allocation.byDay.forEach((value,i)=>{
        if(value===undefined)return
        add(b.group.cells[i],task.id,value)
        add(b.row.cells[i],task.id,value)
      })
    }
    const assignedPeople=new Set<string>()
    function member(uid:string,savedName:string) {
      const info=people.get(uid)??directory.get(uid)
      const name=info?.username??savedName
      assignedPeople.add(name)
      const personal=info?.calendar??standardAvailability
      // Project overrides still control the schedule. The workspace availability
      // is the single denominator across projects, independent of project filters.
      const resource=local.get(name)??local.get(savedName)??{name,...personal}
      const label=info?.displayName&&info.displayName!==name?info.displayName+' · '+name:name
      return branch('member','member:'+uid,{...resource,name:label},personal)
    }
    function legacy(name:string){
      const unassigned=name==='未分配'
      const key=unassigned?'unassigned':'legacy:'+(scope==='legacy'?'':id+':')+name
      return branch(unassigned?'unassigned':'legacy',key,local.get(name)??{name,hoursPerDay:8})
    }
    for(const m of people.values())member(m.id,m.username)
    const leaves=byProject.get(id)??[]
    const lookup=new Map(leaves.map(t=>[t.id,t]))
    const laborTasks=new Set<string>(),virtualNames=new Set<string>()
    for(const a of byResourceProject.get(id)??[]){
      virtualNames.add(a.name)
      const b=branch('virtual','virtual:'+a.id,{name:a.name,hoursPerDay:a.capacity,workdays:a.workdays},
        {hoursPerDay:a.teamCapacity??a.capacity,workdays:a.workdays??standardAvailability.workdays})
      const task=a.task_id&&lookup.get(a.task_id)
      if(task){
        laborTasks.add(task.id)
        assign(b,task,a.quantity,a.dailyHours)
      }
    }
    for(const task of leaves){
      const entry=meta[task.id]
      if(entry?.people?.length){
        for(const p of entry.people)assign(member(p.userId,p.username),task,p.unestimated?null:p.hours,p.dailyHours)
        continue
      }
      const name=entry?.people?'':task.assignee?.trim()
      if(!name && laborTasks.has(task.id))continue
      assign(legacy(name||'未分配'),task,entry?.effortHours??null)
    }
    for(const name of local.keys())if(!assignedPeople.has(name)&&!virtualNames.has(name))legacy(name)
  }
  return [...rows.values()].sort((a,b)=>Number(a.kind==='unassigned')-Number(b.kind==='unassigned')||
    zh.compare(a.name,b.name)||zh.compare(a.kind,b.kind)||a.key.localeCompare(b.key))
}

// Keep callers that only have the old textual project calendars compatible.
// Explicit people still use user IDs in both legacy entry points.
export function combinedWorkload(tasks:Task[],meta:Record<string,TaskMeta>,calendars:Record<string,Resource[]>,start:number,
  days:number,settings?:Record<string,ProjectSettings|null|undefined>){
  const ids=new Set([...tasks.map(t=>t.project_id),...Object.keys(calendars)])
  const projects=[...ids].map(id=>({id,name:id,resources:calendars[id],task_meta:meta,project_settings:settings?.[id]}))
  return resourceWorkload({projects,tasks,start,days,scope:'legacy'}).map(({name,cells})=>({name,cells}))
}
export function workload(tasks:Task[],meta:Record<string,TaskMeta>,resources:Resource[],start:number,days=14,settings?:ProjectSettings|null) {
  const ids=tasks.length?[...new Set(tasks.map(t=>t.project_id))]:['']
  const projects=ids.map(id=>({id,name:id,resources,task_meta:meta,project_settings:settings}))
  return resourceWorkload({projects,tasks,start,days,scope:'legacy'}).map(({name,cells})=>({name,cells}))
}

export interface LoadPeriod { from:number; to:number }
export interface PeriodTotal extends LoadCell { overDays:number[] }
export function workloadPeriods(start:number,days:number,weekly:boolean):LoadPeriod[] {
  const periods:LoadPeriod[]=[]
  for(let i=0;i<days;){
    const weekday=new Date((start+i)*86400000).getUTCDay()||7
    const to=weekly?Math.min(days,i+8-weekday):i+1
    periods.push({from:i,to})
    i=to
  }
  return periods
}
export function periodTotal(cells:LoadCell[],period:LoadPeriod,checkLimit=true):PeriodTotal {
  let hours=0,capacity=0
  const ids=new Set<string>(),missing=new Set<string>(),overDays:number[]=[]
  for(let i=period.from;i<period.to;i++){
    const cell=cells[i]
    hours+=cell.hours
    capacity+=cell.capacity
    if(checkLimit&&overCapacity(cell))overDays.push(i)
    for(const id of cell.taskIds)ids.add(id)
    for(const id of cell.missingIds??[])missing.add(id)
  }
  return {hours,capacity,taskIds:[...ids],missingEstimates:missing.size,overDays}
}
export function taskPeriod(load:TaskLoad,period:LoadPeriod,capacity:number):PeriodTotal {
  let hours=0,present=false,missing=false
  for(let i=period.from;i<period.to;i++){
    const value=load.byDay[i]
    if(value===undefined)continue
    present=true
    if(value===null)missing=true
    else hours+=value
  }
  return {hours,capacity,taskIds:present?[load.task.id]:[],missingEstimates:missing?1:0,overDays:[]}
}
