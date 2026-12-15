import {createHash,randomBytes} from 'node:crypto'
import type {PoolClient} from 'pg'
import type {ProjectRight} from '../projectRights'
import {managesProjectPeople,managesWorkspace} from './projectMembers'
import {accountScope} from './accountScope'
import {InputError} from './teamApi'
export const inviteDigest=(token:string)=>createHash('sha256').update(token).digest('hex')
export const emailAddress=(value:string)=>value.length<=254 && /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/u.test(value)
type PendingInvite = {
  team_id:string; invited_by?:string; project_id:string|null; email:string
  access_mode:string; project_right:ProjectRight|null
}

// Keep the same workspace ceiling as a direct grant. Never turn a request for
// limited access into read access to the entire project.
async function recipientAllowed(db:Pick<PoolClient,'query'>,team:string,email:string,mode:string,right:ProjectRight|null) {
  if(mode==='view' && right===null) return true
  const member=await db.query(`SELECT 1 FROM team_members tm JOIN users u ON u.id=tm.user_id
    WHERE tm.team_id=$1 AND tm.role='viewer' AND lower(trim(u.email))=$2 LIMIT 1`,[team,email])
  return !member.rowCount
}

export async function canHonorInvitation(db:Pick<PoolClient,'query'>,invite:PendingInvite) {
  if(invite.project_id && !await recipientAllowed(db,invite.team_id,invite.email,invite.access_mode,invite.project_right))return false
  if(!invite.invited_by) return true // outstanding invitations issued before the rights migration
  const inviter=(await db.query(accountScope,[invite.invited_by,invite.team_id])).rows[0]
  if(!inviter||inviter.role==='view')return false
  if(inviter.role==='administrator')return true
  if(!invite.project_id) return managesWorkspace(inviter)
  const scope=(await db.query(`SELECT p.user_id,m.access_mode AS project_access,m.project_right FROM projects p
    JOIN project_memberships m ON m.project_id=p.id AND m.user_id=$2 WHERE p.id=$1 AND p.team_id=$3 AND p.archived_at IS NULL`,
    [invite.project_id,inviter.id,invite.team_id])).rows[0]
  return !!scope && managesProjectPeople({...inviter,userId:inviter.id},scope)
}

export async function issueInvite(db:PoolClient,team:string,project:string|null,email:string,role:string,
  grant:{mode:string;right:ProjectRight|null},inviter:string,resource:string|null=null) {
  if(project && !await recipientAllowed(db,team,email,grant.mode,grant.right)) {
    throw new InputError('该邮箱属于工作区只读成员。如需开放全部任务的查看权限，请选择「只读」。',409)
  }
  const token=randomBytes(32).toString('base64url')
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
  await db.query(`INSERT INTO team_email_invites(team_id,project_id,email,account_role,access_mode,project_right,digest,invited_by,conversion_resource_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[team,project,email,role,grant.mode,project?grant.right:null,digest,inviter,resource])
  return {email,path:'/invite#'+token}
}
