import {dayNumber, dayString, taskDays} from './workloadDays'
import type {Task} from '../types'

export interface Availability { hoursPerDay:number; workdays:number[] }
export interface LoadMember {
  id:string
  username:string
  displayName?:string|null
  calendar?:Availability|null
}
export type DailyHours = Record<string,number>
export const standardAvailability:Availability={hoursPerDay:8,workdays:[1,2,3,4,5]}

const validHours=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v) &&
  v>=0 && v<=24 && Math.abs(Math.round(v*100)-v*100)<1e-6

export function validateAvailability(raw:unknown):Availability|null {
  if(raw===null)return null
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('成员日历无效')
  const {hoursPerDay,workdays}=raw as Record<string,unknown>
  if(!validHours(hoursPerDay))throw new Error('每天可用工时应在 0 到 24 小时之间，最多两位小数')
  if(!Array.isArray(workdays)||!workdays.length||workdays.length>7||
    workdays.some(v=>!Number.isInteger(v)||v<0||v>6)||new Set(workdays).size!==workdays.length)
    throw new Error('请至少选一个工作日，工作日不能重复')
  return {hoursPerDay,workdays:[...workdays].sort()}
}

export function sumDailyHours(values:DailyHours) {
  return Object.values(values).reduce((sum,v)=>sum+Math.round(v*100),0)/100
}

// Dates are local project dates, independent of the reader's timezone. Unlisted
// days get no hours. The task end is exclusive at midnight, just like the chart.
export function validateDailyHours(raw:unknown,hours:number,task:Task):DailyHours|undefined {
  if(raw==null)return undefined
  const span=taskDays(task)
  if(!span || task.is_milestone)throw new Error('按天分配需要已排期的非里程碑任务')
  if(typeof raw!=='object'||Array.isArray(raw))throw new Error('逐日工时格式无效')
  const entries=Object.entries(raw)
  if(!entries.length || entries.length>span.end-span.start+1)throw new Error('请核对逐日工时的日期范围')
  const result:DailyHours={}
  for(const [date,value] of entries) {
    const day=dayNumber(date)
    if(day==null || dayString(day)!==date || day<span.start || day>span.end)
      throw new Error('逐日工时必须落在任务已保存的日期内，请先保存排期')
    if(!validHours(value))throw new Error('每日分配需在 0 到 24 小时之间，最多两位小数')
    if(value>0)result[date]=value
  }
  if(!Object.keys(result).length||sumDailyHours(result)!==hours)throw new Error('逐日工时之和应等于总工时且大于零')
  return result
}

export function usableDistribution(values:DailyHours|undefined,hours:number|null,task:Task) {
  if(!values||hours===null)return false
  try{return !!validateDailyHours(values,hours,task)}catch{return false}
}

// Retain an existing split when two manual assignments are merged. Mixing
// explicit dates with a non-zero automatic total requires a new distribution.
export function mergeDailyHours(a:DailyHours|undefined,b:DailyHours|undefined):DailyHours|undefined {
  if(!a||!b)return undefined
  const merged={...a}
  for(const [date,value] of Object.entries(b)){
    merged[date]=Math.round(((merged[date]??0)+value)*100)/100
    if(merged[date]>24)throw new Error('合并后每天的工时不能超过 24 小时')
  }
  return merged
}
