import type {PoolClient} from 'pg'
import type {Operation,Policy,Membership} from '../accountMigration'
import {policyLabels} from '../accountMigration'
import {InputError} from './teamApi'

export async function auditMigration(db:PoolClient,team:string,actor:string,source:string,target:string|null,
  operation:Operation,details:{summary:string;[key:string]:unknown}) {
  await db.query(`INSERT INTO account_migrations(team_id,actor_id,source_id,target_id,operation,details)
    VALUES($1,$2,$3,$4,$5,$6::jsonb)`,[team,actor,source,target,operation,JSON.stringify(details)])
}

export async function grantMembership(db:PoolClient,project:string,target:string,grant:Membership,actor:string) {
  await db.query(`INSERT INTO project_memberships(project_id,user_id,access_mode,project_right)
    VALUES($1,$2,$3,$4) ON CONFLICT(project_id,user_id) DO UPDATE SET
      access_mode=EXCLUDED.access_mode,project_right=EXCLUDED.project_right`,[project,target,grant.mode,grant.right])
  if(grant.manager)await db.query(`INSERT INTO project_status_managers(project_id,user_id,assigned_by)
    VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[project,target,actor])
}

// The old user row, historical versions, messages and work logs remain untouched.
// The caller has locked the workspace and checked both memberships.
export async function changeOwner(db:PoolClient,team:string,project:string,source:string,target:string,actor:string) {
  await db.query(`INSERT INTO project_original_creators(project_id,creator_id,creator_name)
    SELECT p.id,u.id,u.username FROM projects p JOIN users u ON p.user_id=u.id
    WHERE p.id=$1 AND p.user_id=$2 ON CONFLICT(project_id) DO NOTHING`,[project,source])
  await grantMembership(db,project,target,{mode:'edit',right:'admin',manager:false},actor)
  const update=await db.query(`UPDATE projects SET user_id=$1 WHERE id=$2 AND user_id=$3 AND team_id=$4
    AND archived_at IS NULL RETURNING id`,[target,project,source,team])
  if(!update.rowCount)throw new InputError('项目所有者或状态已变化，请重新预览',409)
}

// Scheduled suspension must never expand to another team or a new project
// acquired after the invitation was issued.
export async function assertSingleProject(db:PoolClient,team:string,project:string,source:string) {
  const other=await db.query(`SELECT 1 FROM team_members WHERE user_id=$1 AND (team_id<>$2 OR role IN ('owner','manager'))
    UNION ALL SELECT 1 FROM projects p WHERE p.id<>$3 AND (p.user_id=$1 OR EXISTS
      (SELECT 1 FROM project_memberships m WHERE m.user_id=$1 AND m.project_id=p.id)) LIMIT 1`,[source,team,project])
  if(other.rowCount)throw new InputError('原账号仍管理团队或关联其他项目，请仅撤销本项目访问',409)
}

export async function disableAccount(db:PoolClient,source:string,mergedInto:string|null=null) {
  const changed=await db.query(`UPDATE users SET disabled_at=now(),session_version=session_version+1,
    merged_into=$2,updated_at=now() WHERE id=$1 AND role<>'administrator' AND disabled_at IS NULL
    AND NOT pending_activation AND NOT EXISTS(SELECT 1 FROM team_members WHERE user_id=$1 AND role='owner')
    RETURNING email`,[source,mergedInto])
  if(!changed.rowCount)throw new InputError('该账号受保护或状态已变化，无法停用',409)
  await db.query(`UPDATE team_email_invites SET status='revoked' WHERE status='pending'
    AND (invited_by=$1 OR handoff_source_id=$1 OR email=lower(trim($2::text)))`,[source,changed.rows[0].email])
}

export async function retireFromProject(db:PoolClient,team:string,project:string,source:string,policy:Policy) {
  if(policy==='keep')return
  if(policy==='disable')await assertSingleProject(db,team,project,source)
  await db.query('DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2',[project,source])
  if(policy==='disable')await disableAccount(db,source)
}

type HandoffInvite = {
  id:string;team_id:string;project_id:string;handoff_source_id:string;activation_user_id:string;
  handoff_policy:Policy;invited_by:string;project_name:string;email:string
}

// Accepting a normal invitation can never be used to transfer a project.
// An ownership invitation is bound to a pending personal login and one project.
// Recheck the live grant and the issuing administrator at acceptance, in the
// same transaction as setting the password and issuing the first session.
export async function checkHandoffInvite(db:PoolClient,invite:HandoffInvite,target:string) {
  if(!target||target!==invite.activation_user_id||!Object.hasOwn(policyLabels,invite.handoff_policy))
    throw new InputError('交接邀请无效，请联系超级管理员',410)
  const {rows:[row]}=await db.query(`SELECT a.username AS old_name,b.username AS new_name
    FROM projects p JOIN users a ON a.id=p.user_id
    JOIN users b ON b.id=$3 AND b.pending_activation AND b.disabled_at IS NULL AND b.pending_created_by=$4
    JOIN users sender ON sender.id=$4 AND sender.role='administrator' AND sender.disabled_at IS NULL
    JOIN team_members old ON old.user_id=a.id AND old.team_id=p.team_id
    JOIN team_members next ON next.user_id=b.id AND next.team_id=p.team_id
    JOIN project_memberships grant_to ON grant_to.user_id=b.id AND grant_to.project_id=p.id
    WHERE p.id=$1 AND p.team_id=$5 AND p.user_id=$2 AND p.archived_at IS NULL AND a.disabled_at IS NULL
      AND a.role<>'administrator' AND old.role<>'owner' AND next.role='member'
      AND grant_to.project_right='limited' AND lower(trim(b.email))=$6
    FOR UPDATE OF a,b,old,next,grant_to`,[invite.project_id,invite.handoff_source_id,target,invite.invited_by,invite.team_id,invite.email])
  if(!row)throw new InputError('待交接项目的所有者、人员或权限已变化，请联系超级管理员重新核对',410)
  if(invite.handoff_policy==='disable')await assertSingleProject(db,invite.team_id,invite.project_id,invite.handoff_source_id)
  return row as {old_name:string;new_name:string}
}
export async function finishInvitedHandoff(db:PoolClient,invite:HandoffInvite,names:{old_name:string;new_name:string}) {
  const {team_id:team,project_id:project,handoff_source_id:source,activation_user_id:target,
    invited_by:actor,handoff_policy:policy}=invite
  await changeOwner(db,team,project,source,target,actor)
  await retireFromProject(db,team,project,source,policy)
  await auditMigration(db,team,actor,source,target,'handoff',{
    project,policy,invitation:invite.id,acceptedBy:target,
    summary:'「'+invite.project_name+'」已由 '+names.old_name+' 移交给 '+names.new_name+'，'+policyLabels[policy],
  })
}
