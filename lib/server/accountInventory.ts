import type {PoolClient} from 'pg'
import type {JwtPayload} from '../auth'
import type {Project,Task} from '../../types'
import type {Availability} from '../workloadCalendar'
import type {Resource,TaskMeta} from '../projectWorkspace'
import {inspectAllocations,type Identity,type Membership,type MigrationDetails,type ProjectInventory} from '../accountMigration'
import {projectAccessSql} from '../projectAccessPolicy'
import {assignmentGates} from './assignmentStatus'
import {id,InputError} from './teamApi'

export type MigrationUser=Identity & {
  firstLogin:boolean
  disabled:boolean;pending:boolean;admin:boolean;mergedInto:string|null;teamRole:string
  calendar:Availability|null;teamCount:number;isOwner:boolean;sessionVersion:number;projectCount:number
}
export type MigrationProject=Pick<Project,'id'|'name'|'status_date'|'progress_mode'|'time_granularity'|'project_settings'> & {
  user_id:string;revision:number|null;task_meta:Record<string,TaskMeta>;resources:Resource[]
  sourceGrant:Membership|null;targetGrant:Membership|null;loggedMinutes:number;entries:number
  pending?:ProjectInventory['pending'] & {id:string;userId:string;active:boolean}
}
export function publicIdentity({id,username,email,displayName}:Identity):Identity {
  return {id,username,email,displayName}
}

export async function loadInventory(db:PoolClient,actor:JwtPayload,sourceId:string,targetId?:string,lock=false) {
  if(!actor.teamId || actor.role!=='administrator'||actor.shareProjectId)throw new InputError('仅超级管理员可管理账号迁移',403)
  const team=actor.teamId
  if(lock)await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[team])
  const accounts=await db.query<MigrationUser>(`SELECT u.id,u.username,coalesce(u.email,'') AS email,(u.must_change_password OR u.assigned_initial_password) AS "firstLogin",u.display_name AS "displayName",
    u.role='administrator' AS admin,u.pending_activation AS pending,u.disabled_at IS NOT NULL AS disabled,
    u.merged_into AS "mergedInto",u.session_version AS "sessionVersion",
    tm.role AS "teamRole",tm.workload_calendar AS calendar,
    (SELECT count(*)::int FROM team_members m WHERE m.user_id=u.id) AS "teamCount",
    EXISTS(SELECT 1 FROM team_members m WHERE m.user_id=u.id AND m.role='owner') AS "isOwner",
    (SELECT count(*)::int FROM projects p WHERE p.user_id=u.id OR EXISTS(
      SELECT 1 FROM project_memberships pm WHERE pm.project_id=p.id AND pm.user_id=u.id)) AS "projectCount"
    FROM users u JOIN team_members tm ON tm.team_id=$1 AND tm.user_id=u.id
    WHERE u.id=ANY($2::uuid[]) ORDER BY u.id ${lock?'FOR UPDATE OF u,tm':''}`,
    [team,targetId?[id(sourceId),id(targetId)]:[id(sourceId)]])
  const source=accounts.rows.find(m=>m.id===sourceId),target=accounts.rows.find(m=>m.id===targetId)
  if(!source || source.admin || source.pending || source.id===actor.userId)
    throw new InputError('请选择当前团队中已激活的普通账号',403)
  if(targetId && (!target||target.id===source.id||target.admin||target.disabled||target.pending||target.firstLogin||
      target.teamRole==='viewer'||target.teamRole==='owner'))
    throw new InputError('接收人须为当前工作区中另一位已激活、可协作的个人成员',409)

  const grant=(param:number)=>`(SELECT jsonb_build_object('mode',m.access_mode,'right',m.project_right,'manager',
    EXISTS(SELECT 1 FROM project_status_managers g WHERE g.project_id=p.id AND g.user_id=m.user_id))
    FROM project_memberships m WHERE m.user_id=$${param} AND m.project_id=p.id)`
  const access=projectAccessSql(actor,3,'manage')
  const projects=(await db.query<MigrationProject>(`SELECT p.id,p.name,p.user_id,p.progress_mode,p.status_date,p.time_granularity,
    p.project_settings,w.revision,coalesce(w.task_meta,'{}') AS task_meta,coalesce(w.resources,'[]') AS resources,
    ${grant(1)} AS "sourceGrant",${grant(2)} AS "targetGrant",
    (SELECT count(*)::int FROM workspace_entries a WHERE a.project_id=p.id AND a.user_id=$1) AS entries,
    (SELECT coalesce(sum(a.minutes),0)::int FROM workspace_entries a WHERE a.project_id=p.id AND a.user_id=$1 AND a.kind='time') AS "loggedMinutes",
    (SELECT jsonb_build_object('id',i.id,'userId',u.id,'username',u.username,'displayName',u.display_name,'email',i.email,
      'policy',i.handoff_policy,'expires',i.expires_at,'sent',i.sent_at IS NOT NULL,'active',i.expires_at>now())
      FROM team_email_invites i JOIN users u ON u.id=i.activation_user_id WHERE i.project_id=p.id
      AND i.handoff_source_id=$1 AND i.status='pending') AS pending
    FROM projects p LEFT JOIN project_workspace w ON w.project_id=p.id
    WHERE (${access.sql}) AND (p.user_id=$1 OR EXISTS(
      SELECT 1 FROM project_memberships pm WHERE pm.project_id=p.id AND pm.user_id=$1))
    ORDER BY p.id ${lock?'FOR UPDATE OF p':''}`,[source.id,targetId??null,...access.values])).rows
  const tasks=(await db.query<Task>(`SELECT id,project_id,parent_id,name,assignee,inactive,start_date,end_date,
    percent_done,duration,is_deleted,is_milestone FROM tasks
    WHERE project_id=ANY($1::uuid[]) AND NOT is_deleted ORDER BY project_id,order_index,id`,[projects.map(p=>p.id)])).rows
  const byProject=new Map<string,Task[]>()
  for(const t of tasks){
    if(!byProject.has(t.project_id))byProject.set(t.project_id,[])
    byProject.get(t.project_id)!.push(t)
  }
  const waiting=await assignmentGates(db,projects)
  const inventories=projects.map(p=>{
    const plan=byProject.get(p.id)??[]
    const stats=inspectAllocations(source.id,plan,p.task_meta,p,waiting.get(p.id))
    const {id,name,pending,sourceGrant,loggedMinutes,entries}=p
    const inventory:ProjectInventory={id,name,owner:p.user_id===source.id,access:sourceGrant,...stats,loggedMinutes,entries,
      ...(pending&&{pending:{username:pending.username,displayName:pending.displayName,email:pending.email,sent:pending.sent,policy:pending.policy,expires:pending.expires}})}
    return {project:p,inventory,plan}
  })
  return {team,source,target,inventories,otherProjects:source.projectCount-projects.length}
}
export type Inventory=Awaited<ReturnType<typeof loadInventory>>

export async function migrationDetails(db:PoolClient,user:JwtPayload,sourceId:string):Promise<MigrationDetails> {
  const {source,inventories,team,otherProjects}=await loadInventory(db,user,sourceId)
  const history=await db.query(`SELECT log.id,log.operation,u.username AS actor,log.details->>'summary' AS summary,
    log.created_at AS created FROM account_migrations log JOIN users u ON u.id=log.actor_id
    WHERE log.team_id=$1 AND (log.source_id=$2 OR log.target_id=$2)
    AND (log.actor_id=$3 OR $4) ORDER BY log.created_at DESC LIMIT 20`,[team,source.id,user.userId,user.teamRole==='owner'])
  return {source:publicIdentity(source),teamCount:source.teamCount,isOwner:source.isOwner,otherProjects,
    projects:inventories.map(r=>r.inventory),history:history.rows}
}
