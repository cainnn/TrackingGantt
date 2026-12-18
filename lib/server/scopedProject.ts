import type { PoolClient } from 'pg'
import type { JwtPayload } from '../auth'
import type { Project, Task } from '../../types'
import { canSeeBudget, explicitlyAssigned, mayParticipate, type ProjectGrant } from '../projectRights'
import type { TaskMeta } from '../projectWorkspace'
import { canViewAllProjects } from '../projectAccessPolicy'
import { managesProjectPeople } from './projectMembers'
import { InputError } from './teamApi'

// The creator, assignee display text, team directory and virtual names are never
// authority to read a restricted task. Match both project and canonical user ID.
export function visibleTaskSql(user: JwtPayload, userParam: number, taskExpr: string) {
  if (canViewAllProjects(user)) return `$${userParam}::uuid IS NOT NULL`
  return `(NOT EXISTS (SELECT 1 FROM project_memberships rights WHERE rights.project_id=p.id
      AND rights.user_id=$${userParam}::uuid AND rights.project_right='limited')
    OR EXISTS (SELECT 1 FROM project_workspace access_ws JOIN tasks allowed ON allowed.project_id=access_ws.project_id
      WHERE access_ws.project_id=p.id AND allowed.id=${taskExpr} AND NOT allowed.is_deleted
      AND (access_ws.task_meta->allowed.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$${userParam}::uuid::text))))`
}

export async function assignedTaskIds(db:Pick<PoolClient,'query'>,project:string,userId:string) {
  const {rows}=await db.query<{id:string}>(`SELECT t.id FROM tasks t JOIN project_workspace w ON w.project_id=t.project_id
    WHERE t.project_id=$1 AND NOT t.is_deleted AND (w.task_meta->t.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$2::text))`,[project,userId])
  return new Set(rows.map(t=>t.id))
}

export function publicProject(project: Project, user: JwtPayload) {
  const info = { ...project, can_manage_people: managesProjectPeople(user,project) }
  if (project.project_right==='limited') {
    info.plan_baseline=null
    info.custom_fields=[]
    info.end_date=null
  }
  return info
}

export function assignedRows(tasks:Task[], allowed:Set<string>) {
  return tasks.filter(t=>allowed.has(t.id)).map((t,index)=>({
    ...t,parent_id:t.parent_id && allowed.has(t.parent_id)?t.parent_id:null, order_index:index,
    custom_fields:[], custom_values:{},
  }))
}

export function visibleMeta(meta:Record<string,TaskMeta>, grant:ProjectGrant, userId:string) {
  if (canSeeBudget(grant.project_right)) return meta
  const visible:Record<string,TaskMeta>={}
  for (const [key,entry] of Object.entries(meta)) {
    if (grant.project_right==='limited' && !explicitlyAssigned(entry,userId)) continue
    const safe={...entry}
    delete safe.budgetCents
    if (safe.people) safe.people=safe.people.map(({userId,username,displayName,hours,dailyHours,unestimated})=>
      ({userId,username,hours,...(displayName&&{displayName}),...(unestimated&&{unestimated}),...(dailyHours&&{dailyHours})}))
    visible[key]=safe
  }
  return visible
}

export async function checkParticipation(db: PoolClient,user:JwtPayload,grant:ProjectGrant & {id:string},
  task:string|null,kind:'file'|'time'|'message'|'progress') {
  const assigned=!!task && !!(await db.query(`SELECT 1 FROM project_workspace w JOIN tasks t ON t.project_id=w.project_id
    WHERE w.project_id=$1 AND t.id=$2 AND NOT t.is_deleted AND
    (w.task_meta->t.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$3::text))`,[grant.id,task,user.userId])).rowCount
  if (user.role==='view' || !mayParticipate(grant,kind,assigned)) throw new InputError('当前项目权限不允许对该任务执行此操作',403)
}
