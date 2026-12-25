import type { Task } from '../types'
import type { TaskMeta } from './projectWorkspace'
import { nextChildOrder } from './ganttGroupRows'
import { isUuid } from './projectAccessPolicy'
import { explicitlyAssigned } from './projectRights'
import { scheduleMinute } from './scheduleAnalysis'
import { civilSpan } from './workCalendar'

export type InsertSide = 'before' | 'after'
export type InsertTarget = InsertSide | 'inside'
export type RowReference = {id:string; name:string; number:string}
export type ParentChoice = RowReference & {summary:boolean}
export type PersonalLocation = {
  parent:ParentChoice|null
  anchor?:RowReference
  side?:InsertSide|'end'
  start?:string|null
}
export type PersonalPlacement = {parentId:string|null; anchorId:string|null; side:InsertSide}
export type PersonalMove = {taskIds:string[]; targetId:string; side:InsertTarget}
export type PersonalActions = {
  userId:string
  create:(id:string|null,where:InsertTarget)=>void
  move:(move:PersonalMove)=>void
}
export class PlacementError extends Error {}

export function readPlacement(input:unknown):PersonalPlacement {
  if(input===undefined) return {parentId:null,anchorId:null,side:'after'}
  if(input && typeof input==='object' && !Array.isArray(input) &&
     Object.keys(input).every(k=>['parentId','anchorId','side'].includes(k))) {
    const {parentId,anchorId,side}=input as Record<string,unknown>
    if((parentId===null||isUuid(parentId)) && (anchorId===null||isUuid(anchorId)) &&
       (side==='after'||(side==='before' && anchorId))) {
      return {parentId:parentId?.toLowerCase()??null,anchorId:anchorId?.toLowerCase()??null,side}
    }
  }
  throw new PlacementError('请重新选择父任务和插入位置。')
}

/** A first child converts its parent into a summary. A member must not
 * turn another person's assigned work or a linked endpoint into a summary. */
export function canUseParent(task:Task, summary:boolean, linked:boolean, meta:TaskMeta|undefined, userId:string) {
  if(task.is_deleted || task.inactive || task.is_milestone) return false
  if(summary) return true
  if(linked || meta?.pendingAssignee || meta?.virtualNames?.length || meta?.people?.some(p=>p.userId!==userId)) return false
  return !task.assignee || explicitlyAssigned(meta,userId)
}

export function canMovePersonalTask(task:Task, summary:boolean, meta:TaskMeta|undefined, userId:string) {
  return !summary && !task.is_deleted && !task.inactive && explicitlyAssigned(meta,userId)
}

/** Insert beside the actual sibling, even when the visible rows are filtered
 * or stored sibling indices have gaps. Do not renumber unrelated groups. */
export function planInsertion(tasks:Task[], placement:PersonalPlacement, parents:ParentChoice[], taskId:string) {
  const {parentId,anchorId,side}=placement
  if(parentId && (parentId===taskId || !parents.some(p=>p.id===parentId)))
    throw new PlacementError('父任务不可用。请选择本项目中启用的任务组，或可转为任务组的普通任务。')
  const siblings=tasks.filter(t=>!t.is_deleted && t.id!==taskId && (t.parent_id??null)===parentId)
    .sort((a,b)=>a.order_index-b.order_index)
  const index=siblings.findIndex(t=>t.id===anchorId)
  if(anchorId && index<0) throw new PlacementError('参照任务已移动或删除，请刷新后重新选择插入位置。')
  const at=anchorId?index+(side==='after'?1:0):siblings.length
  const order=anchorId ? Math.max(siblings[index].order_index+(side==='after'?1:0),
    at?siblings[at-1].order_index+1:0) : nextChildOrder(siblings,parentId)
  const shifts:Task[]=[]
  for(let i=at,next=order+1;i<siblings.length && siblings[i].order_index<next;i++,next++) {
    shifts.push({...siblings[i],order_index:next})
  }
  if(order+shifts.length>2147483647) throw new PlacementError('任务顺序超出范围，请先整理该分组。')
  const prefix=parentId ? parents.find(p=>p.id===parentId)!.number+'.' : ''
  return {order,shifts,number:prefix+(at+1)}
}

/** Roll up the old and new branches bottom up. Use civil hours, including
 * across DST boundaries, without rescheduling any leaf or editing its links. */
export function personalSummaries(tasks:Task[], changedParents:(string|null)[]) {
  const byId=new Map(tasks.filter(t=>!t.is_deleted).map(t=>[t.id,t]))
  const children=new Map<string,string[]>()
  for(const t of byId.values()) if(t.parent_id) {
    if(!children.has(t.parent_id))children.set(t.parent_id,[])
    children.get(t.parent_id)!.push(t.id)
  }
  const depths=new Map<string,number>()
  for(const parent of new Set(changedParents)) {
    const path:string[]=[]
    const seen=new Set<string>()
    for(let id=parent;id;id=byId.get(id)?.parent_id??null) {
      if(seen.has(id)||!byId.has(id)) throw new PlacementError('任务层级异常，请先核对父任务。')
      seen.add(id);path.push(id)
    }
    path.forEach((id,i)=>depths.set(id,path.length-i))
  }
  const updates:Task[]=[]
  for(const [id] of [...depths].sort((a,b)=>b[1]-a[1])) {
    const parent=byId.get(id)!
    const ids=children.get(id)
    if(!ids?.length) continue // The last child moved out. Keep the previous span.
    let start=Infinity,end=-Infinity
    for(const child of ids) {
      const t=byId.get(child)!
      start=Math.min(start,scheduleMinute(t.start_date)??Infinity)
      end=Math.max(end,scheduleMinute(t.end_date)??-Infinity)
    }
    if(!Number.isFinite(start)||!Number.isFinite(end)) continue
    const span=civilSpan(start,end)
    if(!span||span.duration>2147483647)throw new PlacementError('摘要日期超出可排范围。')
    if(start===scheduleMinute(parent.start_date)&&end===scheduleMinute(parent.end_date)&&parent.duration===span.duration)continue
    const revised={...parent,...span}
    byId.set(id,revised)
    updates.push(revised)
  }
  return updates
}
