import type { PoolClient } from 'pg'
import type { Task } from '../../types'
import type { JwtPayload } from '../auth'
import { activeScheduleTasks } from '../scheduleAnalysis'
import { buildTaskOutline } from '../taskOutline'
import { addLifecycleBatch } from '../taskLifecycle'
import { canUseParent } from '../personalTaskPlacement'
import type { TaskMeta } from '../projectWorkspace'
import { canCreatePersonalTask } from '../projectRights'
import { relationCodes, type PersonalLink, type PersonalOptions } from '../personalTaskConditions'
import { projectScope, InputError } from './teamApi'

export async function personalTaskMember(db:PoolClient,user:JwtPayload,projectId:string,write:boolean) {
  const grant=await projectScope(db,user,projectId,write,'scoped')
  if(user.role==='view'||!canCreatePersonalTask(grant)) throw new InputError('当前项目权限不能新增任务。',403)
  // Some administrators can inspect projects without being on the assignment roster.
  const member=(await db.query(`SELECT u.username,u.display_name,p.project_settings
    FROM projects p JOIN project_memberships m ON m.project_id=p.id
    JOIN users u ON u.id=m.user_id WHERE p.id=$1 AND m.user_id=$2 AND u.disabled_at IS NULL
    ${write?'FOR SHARE OF m':''}`,[projectId,user.userId])).rows[0]
  if(!member) throw new InputError('请先加入项目，再给自己新增任务。',403)
  return member
}

/** Number the complete hierarchy before filtering. Expose only the fields
 * needed for the selected project's dependency picker, never task metadata. */
export async function personalContext(db:PoolClient,projectId:string,userId:string,write=false) {
  const {rows}=await db.query<Task>(`SELECT id,project_id,name,task_code,parent_id,start_date,end_date,duration,order_index,
    inactive,is_deleted,is_milestone,assignee
    FROM tasks WHERE project_id=$1 AND NOT is_deleted ORDER BY order_index,id`,[projectId])
  const {rows:outline,numbers}=buildTaskOutline(rows)
  const active=new Set(activeScheduleTasks(rows).map(t=>t.id))
  const tasks=outline.filter(r=>!r.hasChildren&&active.has(r.task.id)).map(({task:t})=>({
    id:t.id,name:t.name,number:numbers.get(t.id)!,code:t.task_code,start:t.start_date,end:t.end_date,
  }))
  const {rows:edges}=await db.query<[string,string]>({rowMode:'array',text:
    'SELECT from_task_id,to_task_id FROM dependencies WHERE project_id=$1',values:[projectId]})
  const linked=new Set(edges.flat())
  const meta=await personalAssignments(db,projectId,write)
  const parents=outline.filter(({task,hasChildren})=>active.has(task.id) &&
    canUseParent(task,hasChildren,linked.has(task.id),meta[task.id],userId))
    .map(({task,hasChildren})=>({id:task.id,name:task.name,number:numbers.get(task.id)!,summary:hasChildren}))
  return {rows,options:{tasks,edges,parents}}
}

export async function personalAssignments(db:PoolClient,projectId:string,lock:boolean):Promise<Record<string,TaskMeta>> {
  const {rows}=await db.query('SELECT task_meta FROM project_workspace WHERE project_id=$1'+(lock?' FOR UPDATE':''),[projectId])
  return rows[0]?.task_meta??{}
}

export async function personalLinksMatch(db:PoolClient,projectId:string,taskId:string,links:PersonalLink[]) {
  const {rows}=await db.query(`SELECT from_task_id,to_task_id,type,lag,active FROM dependencies
    WHERE project_id=$1 AND (from_task_id=$2 OR to_task_id=$2)`,[projectId,taskId])
  const expected=new Map(links.map(link=>[link.taskId,link]))
  if(rows.length!==expected.size) return false
  for(const row of rows) {
    const pred=row.to_task_id===taskId
    const other=pred?row.from_task_id:row.to_task_id
    const link=expected.get(other)
    if(!link || !row.active || (link.direction==='pred')!==pred || row.type!==link.type || row.lag!==link.lag) return false
    expected.delete(other)
  }
  return true
}

/** The client never controls both endpoints of a link. Existing tasks retain
 * their original dates, assignments and scheduling mode. */
export async function addPersonalLinks(db:PoolClient,projectId:string,userId:string,
  created:{id:string;code:string;name:string},links:PersonalLink[],options:PersonalOptions) {
  if(!links.length) return
  const byId=new Map(options.tasks.map(t=>[t.id,t]))
  await db.query(`INSERT INTO dependencies(project_id,from_task_id,to_task_id,type,lag,active)
    SELECT $1,CASE WHEN d.direction='pred' THEN d."taskId" ELSE $2::uuid END,
      CASE WHEN d.direction='pred' THEN $2::uuid ELSE d."taskId" END,d.type,d.lag,true
    FROM jsonb_to_recordset($3::jsonb) AS d(direction text,"taskId" uuid,type int,lag int)`,
  [projectId,created.id,JSON.stringify(links)])
  const events=links.map(link=>{
    const other=byId.get(link.taskId)!
    const [from,to]=link.direction==='pred'?[other,created]:[created,other]
    const delta=link.lag?(link.lag<0?'，提前':'，延后')+Math.abs(link.lag)/60+' 小时':''
    return {taskId:to.id,taskCode:to.code??'',projectId,userId,event_type:'dep_added',field_name:'dependency',
      description:'添加 '+relationCodes[link.type]+' 依赖「'+from.name+'」→「'+to.name+'」'+delta}
  })
  for(let i=0;i<events.length;i+=500) await addLifecycleBatch(db,events.slice(i,i+500))
}
