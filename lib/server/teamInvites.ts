import {createHash,randomBytes} from 'node:crypto'
import type {PoolClient} from 'pg'
import type {ProjectRight} from '../projectRights'
import {managesWorkspace,projectAccessSql} from '../projectAccessPolicy'
import {accountScope} from './accountScope'
import {InputError} from './teamApi'
import {personalRoster,taskBindings} from './taskInvitations'
export const inviteDigest=(token:string)=>createHash('sha256').update(token).digest('hex')
export const emailAddress=(value:string)=>value.length<=254 && /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/u.test(value)
type PendingInvite = {
  id:string;team_id:string; invited_by?:string; project_id:string|null; email:string
  access_mode:string; project_right:ProjectRight|null
  account_role:string;activation_user_id:string|null;conversion_resource_id:string|null;handoff_source_id:string|null
}

// Apply the same workspace ceiling to invitations and direct project grants.
async function recipientAllowed(db:Pick<PoolClient,'query'>,team:string,email:string,mode:string,right:ProjectRight|null) {
  if(mode==='view' && right===null) return true
  const member=await db.query(`SELECT 1 FROM team_members tm JOIN users u ON u.id=tm.user_id
    WHERE tm.team_id=$1 AND tm.role='viewer' AND lower(trim(u.email))=$2 LIMIT 1`,[team,email])
  return !member.rowCount
}

export async function invitationScope(db:Pick<PoolClient,'query'>,invite:PendingInvite) {
  if(invite.project_id && !await recipientAllowed(db,invite.team_id,invite.email,invite.access_mode,invite.project_right))return null
  const tasks=await taskBindings(db,invite)
  if(!invite.invited_by) return tasks.length?null:{tasks} // ordinary invitations issued before the rights migration
  const inviter=(await db.query(accountScope,[invite.invited_by,invite.team_id])).rows[0]
  if(!inviter||inviter.role==='view')return null
  if(!invite.project_id) return managesWorkspace(inviter)?{tasks}:null
  if(tasks.length) {
    // A task creator cannot invite an editor, activate an identity, convert
    // a resource or transfer a project, even if the stored grant changes.
    if(invite.account_role!=='member'||invite.access_mode!=='view'||invite.project_right!=='limited'||
       invite.activation_user_id||invite.conversion_resource_id||invite.handoff_source_id||
       !tasks.some(t=>t.eligible))return null
    const roster=await personalRoster(db,invite.project_id)
    return roster.some(m=>m.id===inviter.id)?{tasks}:null
  }
  const access=projectAccessSql({...inviter,userId:inviter.id},2,'manage')
  return (await db.query(`SELECT 1 FROM projects p WHERE p.id=$1 AND (${access.sql})`,
    [invite.project_id,...access.values])).rowCount?{tasks}:null
}

/** Rotate the secret in place so a manager renewing a task invitation keeps its bindings. */
export async function renewTaskInvitation(db:PoolClient,invite:PendingInvite) {
  const scope=await invitationScope(db,invite)
  if(!scope?.tasks.length)throw new InputError('原任务或邀请人权限已变化，请先撤销邀请。',409)
  const token=randomBytes(32).toString('base64url')
  await db.query(`UPDATE team_email_invites SET digest=$2,expires_at=now()+interval '7 days',sent_at=NULL
    WHERE id=$1 AND status='pending'`,[invite.id,inviteDigest(token)])
  return {email:invite.email,path:'/invite#'+token}
}

export async function issueInviteRecord(db:PoolClient,team:string,project:string|null,email:string,role:string,
  grant:{mode:string;right:ProjectRight|null},inviter:string,resource:string|null=null,activationUser:string|null=null) {
  if ((await db.query('SELECT 1 FROM users WHERE lower(trim(email))=$1 AND disabled_at IS NOT NULL',[email])).rowCount) {
    throw new InputError('该邮箱所属账号已停用，请联系管理员',409)
  }
  if(project && !await recipientAllowed(db,team,email,grant.mode,grant.right)) {
    throw new InputError('该邮箱属于工作区只读成员。如需开放全部任务的查看权限，请选择「只读」。',409)
  }
  if(activationUser) {
    if(!project||resource)throw new InputError('激活链接必须关联项目')
    await db.query("UPDATE team_email_invites SET status='revoked' WHERE activation_user_id=$1 AND status='pending'",[activationUser])
  } else if(project && (await db.query(`SELECT 1 FROM team_email_invites WHERE team_id=$1 AND project_id=$2
      AND email=$3 AND activation_user_id IS NOT NULL AND status='pending'`,[team,project,email])).rowCount) {
    throw new InputError('成员正在等待激活，请在成员列表中更新激活链接',409)
  }
  const token=randomBytes(32).toString('base64url')
  if(project) {
    const prior=(await db.query(`SELECT id,project_id,invited_by FROM team_email_invites
      WHERE project_id=$1 AND email=$2 AND status='pending'`,[project,email])).rows[0]
    if(prior&&(await taskBindings(db,prior)).length)
      throw new InputError('该邮箱已有任务邀请，请在项目人员中更新或撤销原邀请。',409)
  }
  if(resource) {
    await db.query("UPDATE team_email_invites SET status='revoked' WHERE project_id=$1 AND conversion_resource_id=$2 AND status='pending' AND expires_at<=now()",[project,resource])
    const other=await db.query(`SELECT 1 FROM team_email_invites WHERE project_id=$1 AND conversion_resource_id=$2
      AND status='pending' AND email<>$3`,[project,resource,email])
    if(other.rowCount) throw new InputError('该资源已有待接受的转换邀请，请先撤销原邀请',409)
  }
  const collision=await db.query(`SELECT 1 FROM team_email_invites WHERE team_id=$1 AND project_id IS NOT DISTINCT FROM $2 AND email=$3
    AND status='pending' AND expires_at>now() AND conversion_resource_id IS DISTINCT FROM $4::uuid`,[team,project,email,resource])
  if(collision.rowCount) throw new InputError('该邮箱有其他待处理的项目邀请，请先接受或撤销原邀请',409)
  await db.query("UPDATE team_email_invites SET status='revoked' WHERE team_id=$1 AND project_id IS NOT DISTINCT FROM $2 AND email=$3 AND status='pending'",[team,project,email])
  const digest=inviteDigest(token)
  const created=await db.query(`INSERT INTO team_email_invites(team_id,project_id,email,account_role,access_mode,project_right,digest,invited_by,conversion_resource_id,activation_user_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,[team,project,email,role,grant.mode,project?grant.right:null,digest,inviter,resource,activationUser])
  return {id:created.rows[0].id as string,link:{email,path:'/invite#'+token}}
}

export async function issueInvite(...args:Parameters<typeof issueInviteRecord>) {
  return (await issueInviteRecord(...args)).link
}
