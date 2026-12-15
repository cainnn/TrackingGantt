import {dayString} from './workloadDays'
import {periodTotal,taskPeriod,type LoadPeriod,type PeriodTotal,type PersonLoad,type ProjectLoad,type TaskLoad} from './resourceWorkload'

export type LoadMetric='hours'|'percent'|'tasks'
export const kindTitles={member:'团队成员',virtual:'虚拟资源',legacy:'未关联姓名',unassigned:'未分配'}
export const prettyHours=(value:number)=>Math.round(value*100)/100
export const taskHref=(task:{project_id:string;id:string},legacy=false)=>
  '/projects/'+task.project_id+'?task='+task.id+(legacy?'&allocate=legacy':'')
export function dateCaption(start:number,period:LoadPeriod,full=false) {
  const format=(offset:number)=>dayString(start+offset).slice(full?0:5)
  return period.to===period.from+1 ? format(period.from) : format(period.from)+' 至 '+format(period.to-1)
}
export function loadValue(cell:PeriodTotal,metric:LoadMetric,unassigned=false):number|string {
  if(!cell.taskIds.length)return ''
  if(metric==='tasks')return cell.taskIds.length
  if(cell.missingEstimates===cell.taskIds.length&&!cell.hours)return '待估算'
  if(metric==='hours')return prettyHours(cell.hours)
  if(unassigned)return '—'
  if(!cell.capacity)return cell.hours?'超载':'—'
  return prettyHours(100*cell.hours/cell.capacity)+'%'
}
export function resourceInfo(row:PersonLoad){
  const projects=row.projects.filter(p=>p.tasks.length)
  const count=projects.length||row.projects.length
  const label=kindTitles[row.kind]
  if(row.kind==='legacy')return label+' · '+row.projects[0].name
  return label+' · '+count+' 个项目'
}
export function summary(row:PersonLoad,period:LoadPeriod){
  return periodTotal(row.cells,period,row.kind!=='unassigned')
}
// Each child uses a fraction of the same person's available time. No capacity
// is created by expanding projects or tasks, including in exported percentages.
export function subtotal(row:PersonLoad,period:LoadPeriod,group?:ProjectLoad,task?:TaskLoad){
  if(!group&&!task)return summary(row,period)
  // Child rows need the person's capacity, not a second enumeration of all
  // their task IDs. In large teams that would be quadratic in assignments.
  let capacity=0
  for(let day=period.from;day<period.to;day++)capacity+=row.cells[day].capacity
  if(task)return taskPeriod(task,period,capacity)
  return {...periodTotal(group!.cells,period,false),capacity}
}
export function workloadReport(rows:PersonLoad[],start:number,periods:LoadPeriod[],metric:LoadMetric) {
  const whole={from:0,to:periods.at(-1)?.to??0}
  const columns=['资源','类型','资源标识','项目','任务','范围内工时','可用工时','超载日期','未估算任务数','分配方式',
    ...periods.map(p=>dateCaption(start,p,true))]
  const data:(string|number)[][]=[]
  for(const row of rows){
    const entry=(group?:ProjectLoad,task?:TaskLoad)=>{
      const total=subtotal(row,whole,group,task)
      const days=total.overDays.map(day=>dayString(start+day)).join('、')
      const distribution=task?!task.byDay.length?'未排期':task.stale?'排期有变，待核对':task.manual?'按天分配':'自动分摊':''
      data.push([row.name,kindTitles[row.kind],row.key,group?.name??'所有所选项目',task?.task.name??(group?'项目小计':'资源合计'),
        total.missingEstimates&&!total.hours?'待估算':prettyHours(total.hours),
        group||row.kind==='unassigned'?'':prettyHours(total.capacity),days,total.missingEstimates,distribution,
        ...periods.map(p=>loadValue(subtotal(row,p,group,task),metric,row.kind==='unassigned'))])
    }
    entry()
    for(const group of row.projects)if(group.tasks.length){
      entry(group)
      for(const task of group.tasks)entry(group,task)
    }
  }
  return {columns,data}
}
