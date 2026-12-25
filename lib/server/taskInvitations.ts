import type { PoolClient } from 'pg'
import type { AssigneeChoice, PersonalAssignee } from '../personalTask'
import type { TaskMeta } from '../projectWorkspace'
import { canCreatePersonalTask } from '../projectRights'
import { addLifecycleBatch } from '../taskLifecycle'
import { projectMembers } from './projectMembers'
import { InputError } from './teamApi'

type Db = Pick<PoolClient,'query'>
type Invite = {id:string;project_id:string|null;invited_by?:string|null}
type Binding = {id:string;name:string;task_code:string;recipient:string;eligible:boolean}

/** Return only public identity fields. Read-only users cannot take responsibility. */
export async function personalRoster(db:Db,project:string):Promise<PersonalAssignee[]> {
  const members=await projectMembers(db,project)
  return members.filter(m=>m.role!=='viewer' && canCreatePersonalTask({
    project_access:m.access,project_right:m.project_right,
  })).map(m=>({id:m.id,username:m.username,...(m.displayName&&{displayName:m.displayName}),...(m.pending&&{pending:true})}))
}

export function personAllocation(member:PersonalAssignee) {
  return {userId:member.id,username:member.username,hours:0,unestimated:true,
    ...(member.displayName&&{displayName:member.displayName})}
}

const liveAssignment=`NOT t.is_deleted AND t.inactive IS NOT TRUE AND
  w.task_meta->t.id::text->'pendingAssignee'->>'inviteId'=l.new_value AND
  w.task_meta->t.id::text->'people'='[]'::jsonb AND
  NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id=t.id AND c.project_id=t.project_id AND NOT c.is_deleted)`

/** Reuse only the actor's own pending invitations without exposing email or tokens. */
export async function pendingChoices(db:Db,project:string,actor:string) {
  return (await db.query<AssigneeChoice>(`SELECT DISTINCT i.id,
      w.task_meta->t.id::text->'pendingAssignee'->>'name' AS username,true AS invited
    FROM team_email_invites i JOIN task_lifecycle l ON l.project_id=i.project_id AND l.new_value=i.id::text
    JOIN tasks t ON t.id=l.task_id AND t.project_id=l.project_id
    JOIN project_workspace w ON w.project_id=t.project_id
    WHERE i.project_id=$1 AND i.status='pending' AND i.expires_at>now() AND i.invited_by=$2 AND l.created_by=$2
      AND l.event_type='created' AND l.field_name='assignee_invite' AND ${liveAssignment}
    ORDER BY username,i.id`,[project,actor])).rows
}

/** A creation event binds the invitation ID, actor, project and task. A separate
 * live assignment must still match. A later edit, deletion or promotion to a
 * summary must not be overwritten when the recipient finally accepts. */
export async function taskBindings(db:Db,invite:Invite) {
  if(!invite.project_id)return []
  return (await db.query<Binding>(`SELECT t.id,t.name,t.task_code,
      w.task_meta->t.id::text->'pendingAssignee'->>'name' AS recipient,
      (l.created_by=$3 AND ${liveAssignment}) AS eligible
    FROM task_lifecycle l JOIN tasks t ON t.id=l.task_id AND t.project_id=l.project_id
    LEFT JOIN project_workspace w ON w.project_id=l.project_id
    WHERE l.project_id=$1 AND l.event_type='created' AND l.field_name='assignee_invite' AND l.new_value=$2
    ORDER BY l.created_at,t.id`,[invite.project_id,invite.id,invite.invited_by])).rows
}

/** All invite operations lock team then project. Merge only the affected task
 * entries under the workspace lock, preserving other metadata and estimates. */
export async function resolveInvitedTasks(db:PoolClient,project:string,inviteId:string,bindings:Binding[],userId?:string) {
  if(!bindings.length)return
  const member=userId?(await personalRoster(db,project)).find(m=>m.id===userId):null
  if(userId&&!member)throw new InputError('当前账号不能承担该项目任务，请联系项目管理员。',409)
  const saved=(await db.query('SELECT task_meta FROM project_workspace WHERE project_id=$1 FOR UPDATE',[project])).rows[0]
  const changes:Record<string,TaskMeta>={}
  for(const task of bindings) {
    const meta:TaskMeta|undefined=saved?.task_meta[task.id]
    if(meta?.pendingAssignee?.inviteId!==inviteId)continue
    const next={...meta}
    delete next.pendingAssignee
    if(member&&task.eligible)next.people=[personAllocation(member)]
    changes[task.id]=next
  }
  if(!Object.keys(changes).length) {
    if(userId)throw new InputError('待分配的任务已变化，请联系项目管理员。',409)
    return
  }
  await db.query(`UPDATE project_workspace SET task_meta=task_meta || $2::jsonb,
    revision=revision+1,updated_at=now() WHERE project_id=$1`,[project,JSON.stringify(changes)])
  if(!member)return
  const events=bindings.filter(t=>t.eligible&&changes[t.id]).map(t=>({
    taskId:t.id,taskCode:t.task_code,projectId:project,userId:member.id,event_type:'updated',field_name:'assignee',
    new_value:member.displayName||member.username,description:'接受邀请，负责「'+t.name+'」',
  }))
  for(let offset=0;offset<events.length;offset+=500)await addLifecycleBatch(db,events.slice(offset,offset+500))
}
