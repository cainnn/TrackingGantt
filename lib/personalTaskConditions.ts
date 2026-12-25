import { CONSTRAINT_NEEDS_DATE } from '../components/GanttChart/constants'
import { MIN_PER_HOUR } from './clientTime'
import type { ParentChoice } from './personalTaskPlacement'
import { isUuid } from './projectAccessPolicy'
import { isWholeHour } from './projectPrecision'
import { projectSettings, type ProjectSettings } from './projectSettings'
import { scheduleMinute } from './scheduleAnalysis'
import { civilTime, spanForWork, type ScheduleSpan } from './workCalendar'

export type PersonalLink = {
  direction:'pred'|'succ'
  taskId:string
  type:number
  lag:number // Elapsed minutes, matching the Gantt dependency convention.
}
export interface PersonalRules {
  links:PersonalLink[]
  fit:boolean
  constraintType:string
  constraintDate:string|null
  deadline:string|null
}
export interface LinkTarget {
  id:string
  number:string
  name:string
  code:string|null
  start:string|null
  end:string|null
}
export interface PersonalOptions {
  tasks:LinkTarget[]
  parents?:ParentChoice[]
  edges:[string,string][]
}
export const relationNames = ['开始 → 开始', '开始 → 完成', '完成 → 开始', '完成 → 完成']
export const relationCodes = ['SS','SF','FS','FF']
export const emptyRules = ():PersonalRules => ({
  links:[], fit:true, constraintType:'asap', constraintDate:null, deadline:null,
})
export class PersonalRuleError extends Error {}

function check(condition:unknown, message:string):asserts condition {
  if (!condition) throw new PersonalRuleError(message)
}

function wholeHour(value:unknown):value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):00$/.test(value) && scheduleMinute(value)!=null
}

function record(value:unknown, keys:string[]):value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).every(k=>keys.includes(k))
}

export function readPersonalRules(value:unknown):PersonalRules {
  if (value===undefined) return emptyRules()
  check(record(value,Object.keys(emptyRules())), '请核对新增任务的排程条件。')
  const {links,fit,constraintType,constraintDate,deadline}=value
  check(Array.isArray(links) && typeof fit==='boolean','请核对前置和后续任务。')
  check(typeof constraintType==='string' && (constraintType==='asap'||CONSTRAINT_NEEDS_DATE.has(constraintType)), '请选择有效的日期限制。')
  check(constraintDate===null || wholeHour(constraintDate), '限制时间须为有效日期和整点。')
  check(CONSTRAINT_NEEDS_DATE.has(constraintType) === !!constraintDate, '请核对日期限制和限制时间。')
  check(deadline===null || wholeHour(deadline), '截止时间须为有效日期和整点。')
  const unique = new Set<string>()
  const result:PersonalLink[]=links.map(item=>{
    check(record(item,['direction','taskId','type','lag']), '只能设置直接关联新任务的前置或后续。')
    const {direction,taskId,type,lag}=item
    check((direction==='pred'||direction==='succ') && isUuid(taskId), '请选择有效的关联任务。')
    check(typeof type==='number' && Number.isInteger(type) && type>=0 && type<=3, '请选择有效的依赖类型。')
    check(typeof lag==='number' && isWholeHour(lag) && Math.abs(lag)<=2147483647, '间隔须为整数小时，提前请填负数。')
    const id=taskId.toLowerCase()
    check(!unique.has(id),'同一个任务只能关联一次，不能同时作为前置和后续。')
    unique.add(id)
    return {direction,taskId:id,type,lag}
  })
  return {links:result,fit,constraintType,constraintDate,deadline}
}

/** The only possible new cycle runs from a successor back to a predecessor.
 * Check every branch together, including dormant links, in one graph walk. */
function validateLinks(options:PersonalOptions,links:PersonalLink[],id:string) {
  const before = new Set<string>(), queue:string[]=[]
  for(const link of links) {
    check(link.taskId!==id,'任务不能关联自身。')
    if(link.direction==='pred') before.add(link.taskId)
    else queue.push(link.taskId)
  }
  if (!before.size || !queue.length) return
  const next=new Map<string,string[]>()
  for (const [from,to] of options.edges) {
    if (!next.has(from)) next.set(from,[])
    next.get(from)!.push(to)
  }
  const seen=new Set(queue)
  for(let i=0;i<queue.length;i++) {
    const current=queue[i]
    check(!before.has(current),'所选后续已直接或间接指向前置任务，会形成循环依赖。请更换关联任务。')
    for(const target of next.get(current)??[]) {
      if(!seen.has(target)) {seen.add(target);queue.push(target)}
    }
  }
}

type Bound = {at:number; finish:boolean; lower:boolean; source:string}
const stamp=(minute:number)=>civilTime(minute)?.slice(0,16).replace('T',' ')

/** Fit only the new task between fixed neighbours. Each dependency is one
 * lower or upper bound on its start or finish. Never cascade the rest of the plan. */
export function planPersonalTask(initial:ScheduleSpan, hours:number, settings:ProjectSettings|null|undefined,
  options:PersonalOptions, rules:PersonalRules, id:string) {
  const config=projectSettings(settings)
  const calendar=config.calendar, work=hours*MIN_PER_HOUR
  validateLinks(options,rules.links,id)
  const byId=new Map(options.tasks.map(t=>[t.id,t]))
  const bounds:Bound[]=[]
  let incoming=false
  for(const link of rules.links) {
    const target=byId.get(link.taskId)
    check(target,'关联任务已删除、停用或不属于当前项目，请重新选择。')
    const pred=link.direction==='pred'
    incoming ||= pred
    const otherFinish=!!(link.type & (pred?2:1))
    const anchor=scheduleMinute(otherFinish?target.end:target.start)
    const source=(pred?'前置':'后续')+'「'+target.number+' '+target.name+'」'
    check(anchor!=null,source+'缺少有效的'+(otherFinish?'完成':'开始')+'时间。')
    const at=pred?anchor+link.lag:anchor-link.lag
    check(civilTime(at),source+'的间隔超出排期范围。')
    bounds.push({at,finish:!!(link.type & (pred?1:2)),lower:pred,source})
  }
  if(rules.constraintDate) {
    const at=scheduleMinute(rules.constraintDate)!
    const type=rules.constraintType,finish=type.includes('finish')
    if(type.startsWith('must')||type.includes('noearlier')) bounds.push({at,finish,lower:true,source:'日期限制'})
    if(type.startsWith('must')||type.includes('nolater')) bounds.push({at,finish,lower:false,source:'日期限制'})
  }

  let span=initial
  if(rules.fit && bounds.length) {
    const range=(at:number,reverse=false,minutes=work) => {
      const result=spanForWork(civilTime(at),minutes,calendar,true,reverse)
      check(result && result.duration<=2147483647,'排期超出可用范围，请检查日期、工期和间隔。')
      return result
    }
    // A finish lower bound during a day off requires one more working hour
    // after the last possible earlier finish. Apply the inverse to start caps.
    let earliest:ScheduleSpan|undefined, latest:ScheduleSpan|undefined
    for(const b of bounds) {
      const at=(b.lower?Math.ceil:Math.floor)(b.at/MIN_PER_HOUR)*MIN_PER_HOUR
      let candidate=range(at,b.finish)
      if(b.lower && b.finish && scheduleMinute(candidate.end_date)!<at)
        candidate=range(scheduleMinute(candidate.start_date)!+MIN_PER_HOUR)
      if(!b.lower && !b.finish && scheduleMinute(candidate.start_date)!>at)
        candidate=range(scheduleMinute(range(at,true,MIN_PER_HOUR).start_date)!)
      if(b.lower && (!earliest || candidate.start_date>earliest.start_date)) earliest=candidate
      if(!b.lower && (!latest || candidate.start_date<latest.start_date)) latest=candidate
    }
    if(earliest && (incoming || span.start_date<earliest.start_date)) span=earliest
    if(latest && ((!incoming && rules.links.length>0) || span.start_date>latest.start_date) &&
      (!earliest || earliest.start_date<=latest.start_date)) span=latest
  }
  for(const b of bounds) {
    const actual=scheduleMinute(b.finish?span.end_date:span.start_date)!
    if(b.lower ? actual<b.at : actual>b.at) {
      throw new PersonalRuleError(b.source+'要求新任务'+(b.finish?'完成':'开始')+'时间不'+(b.lower?'早':'晚')+'于 '+stamp(b.at)+'。请调整工期、间隔或排期条件。')
    }
  }
  const autoSchedule=rules.fit && config.autoSchedule && (incoming || !!rules.constraintDate)
  return {span,autoSchedule,pastDeadline:!!rules.deadline && span.end_date.slice(0,16)>rules.deadline}
}
