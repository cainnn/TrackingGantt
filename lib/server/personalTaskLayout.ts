import type { PoolClient } from 'pg'
import type { Task } from '../../types'
import { buildTaskRowMove } from '../clientTaskMove'
import { canMovePersonalTask, canUseParent, personalSummaries, PlacementError } from '../personalTaskPlacement'
import { activeScheduleTasks } from '../scheduleAnalysis'
import { buildTaskOutline } from '../taskOutline'
import { addLifecycleBatch } from '../taskLifecycle'
import { readPlanState } from './planRevision'
import { id, InputError } from './teamApi'
import { personalAssignments } from './personalTaskLinks'

/** Only server-derived sibling indices, parent IDs and ancestor spans may be
 * written. Never accept task patches from the personal endpoint. */
export async function applyPersonalLayout(db:PoolClient,projectId:string,userId:string,tasks:Task[],order:Task[],parents:(string|null)[]) {
  if(order.length) {
    const result=await db.query(`UPDATE tasks t SET parent_id=x.parent_id,order_index=x.order_index,updated_at=NOW()
      FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,parent_id uuid,order_index integer)
      WHERE t.project_id=$1 AND t.id=x.id AND NOT t.is_deleted`,
    [projectId,JSON.stringify(order.map(({id,parent_id,order_index})=>({id,parent_id,order_index})))])
    if(result.rowCount!==order.length)throw new InputError('任务顺序已变化，请刷新后重试。',409)
  }
  if(!parents.some(Boolean))return
  let updates
  try { updates=personalSummaries(tasks,parents) }
  catch(e) {
    if(e instanceof PlacementError)throw new InputError(e.message)
    throw e
  }
  if(!updates.length)return
  const result=await db.query(`UPDATE tasks t SET start_date=x.start_date,end_date=x.end_date,duration=x.duration,updated_at=NOW()
    FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,start_date timestamp,end_date timestamp,duration integer)
    WHERE t.project_id=$1 AND t.id=x.id AND NOT t.is_deleted`,
  [projectId,JSON.stringify(updates.map(({id,start_date,end_date,duration})=>({id,start_date,end_date,duration})))])
  if(result.rowCount!==updates.length)throw new InputError('摘要任务已变化，请刷新后重试。',409)
  const previous=new Map(tasks.map(task=>[task.id,task]))
  const span=(t:Task)=>[t.start_date,t.end_date].map(s=>s?.slice(0,16).replace('T',' ')??'—').join(' 至 ')
  const events=updates.map(t=>({
    projectId,userId,taskId:t.id,taskCode:t.task_code,event_type:'updated',field_name:'summary',
    old_value:span(previous.get(t.id)!),new_value:span(t),description:'按子任务汇总日期 · '+span(t),
  }))
  for(let i=0;i<events.length;i+=500)await addLifecycleBatch(db,events.slice(i,i+500))
}

export async function movePersonalTasks(db:PoolClient,projectId:string,userId:string,input:Record<string,unknown>) {
  if(Object.keys(input).some(k=>!['taskIds','targetId','side','revision'].includes(k)) ||
    !Array.isArray(input.taskIds) || !input.taskIds.length || (input.side!=='before' && input.side!=='after' && input.side!=='inside') ||
    typeof input.revision!=='string' || !input.revision) throw new InputError('请从任务列表拖动本人任务。')
  const taskIds=input.taskIds.map(v=>id(v).toLowerCase()),targetId=id(input.targetId).toLowerCase()
  if(new Set(taskIds).size!==taskIds.length || taskIds.includes(targetId))throw new InputError('不能重复移动任务或移到自身。')
  const meta=await personalAssignments(db,projectId,true)
  const {tasks,revision,dependencies}=await readPlanState(db,projectId)
  if(revision!==input.revision)throw new InputError('项目计划已有变化，已请求刷新，请核对后重新拖动。',409)
  const {numbers,rows}=buildTaskOutline(tasks)
  const active=new Set(activeScheduleTasks(tasks).map(t=>t.id))
  const byId=new Map(rows.map(r=>[r.task.id,r]))
  const target=byId.get(targetId)?.task
  if(!target || target.parent_id && byId.get(target.parent_id)?.task.is_milestone)
    throw new InputError('请选择当前项目中的有效位置。')
  if(target.parent_id && !active.has(target.parent_id))throw new InputError('不能将任务移到停用的分组。')
  if(input.side==='inside') {
    const linked=dependencies.some(d=>d.from_task_id===targetId||d.to_task_id===targetId)
    if(!canUseParent(target,byId.get(targetId)!.hasChildren,linked,meta[targetId],userId))
      throw new InputError('该任务不能作为父任务。')
  }
  for(const taskId of taskIds) {
    const row=byId.get(taskId)
    if(!row || !active.has(taskId) || !canMovePersonalTask(row.task,row.hasChildren,meta[taskId],userId))
      throw new InputError('只能拖动明确分配给自己的末级任务。',403)
  }
  const plan=buildTaskRowMove(tasks,taskIds,targetId,input.side)
  if(plan.invalidReason)throw new InputError(plan.invalidReason)
  if(!plan.updates.length)return {count:0}
  const order=new Map(plan.updates.map(t=>[t.id,t]))
  const next=tasks.map(t=>order.get(t.id)??t)
  const parents=taskIds.map(k=>byId.get(k)!.task.parent_id).filter(p=>p!==plan.parentId)
  if(parents.length)parents.push(plan.parentId)
  await applyPersonalLayout(db,projectId,userId,next,plan.updates,parents)
  const after=buildTaskOutline(next).numbers
  const events=taskIds.map(taskId=>{
    const task=byId.get(taskId)!.task
    return {taskId,taskCode:task.task_code,projectId,userId,event_type:'moved',field_name:'order_index',
      old_value:String(task.order_index),new_value:String(order.get(taskId)?.order_index??task.order_index),
      description:'调整任务位置 · '+numbers.get(taskId)+' → '+after.get(taskId)}
  })
  for(let i=0;i<events.length;i+=500) await addLifecycleBatch(db,events.slice(i,i+500))
  return {count:taskIds.length,number:after.get(taskIds[0])}
}
