import {randomUUID} from 'node:crypto'
import pool from '../db'
import type {JwtPayload} from '../auth'
import {getAccessibleProject} from '../projectAccess'
import {InputError} from './teamApi'
import {managesProjectPeople,managesWorkspace} from './projectMembers'
import {PROJECT_RIGHTS,isProjectRight} from '../projectRights'
import {inviteDigest,canHonorInvitation} from './teamInvites'
import {openPassword,smtpRequest} from './teamMail'

/** Deliver only after the transaction creating the invitation has committed.
 * The recipient, owner and activation scope always come from the saved grant.
 * The opaque message ID is separate from the one-time activation secret. */
export async function sendInvitation(user:JwtPayload,token:unknown){
  const team=user.teamId
  if(!team||user.shareProjectId||user.role==='view')throw new InputError('无权发送邀请',403)
  const saved=(await pool.query('SELECT * FROM team_mail_settings WHERE team_id=$1',[team])).rows[0]
  if(!saved)throw new InputError('请先配置团队发件邮箱',409)
  if(typeof token!=='string'||!/^[\w-]{43}$/.test(token))throw new InputError('邀请链接无效')
  const invite=(await pool.query(`SELECT i.id,i.team_id,i.email,i.project_id,i.invited_by,i.project_right,i.access_mode,i.activation_user_id,i.handoff_source_id,t.name,p.name AS project_name FROM team_email_invites i JOIN teams t ON i.team_id=t.id LEFT JOIN projects p ON p.id=i.project_id
    WHERE i.digest=$1 AND i.team_id=$2 AND i.status='pending' AND i.expires_at>now()`,[inviteDigest(token),team])).rows[0]
  if(!invite)throw new InputError('邀请链接已失效',410)
  const project=invite.project_id ? (await getAccessibleProject(invite.project_id,user)).rows[0]:null
  if(invite.project_id ? !project || !managesProjectPeople(user,project) : !managesWorkspace(user)) throw new InputError('无权发送此邀请',403)
  if(invite.activation_user_id) {
    const grant=(await pool.query(`SELECT m.access_mode,m.project_right FROM project_memberships m
      JOIN users u ON u.id=m.user_id AND u.pending_activation
      JOIN team_members tm ON tm.team_id=$1 AND tm.user_id=m.user_id
      WHERE m.project_id=$2 AND m.user_id=$3 AND lower(trim(u.email))=$4`,
      [team,invite.project_id,invite.activation_user_id,invite.email])).rows[0]
    if(!grant)throw new InputError('激活链接已失效',410)
    Object.assign(invite,grant)
  }
  if(!await canHonorInvitation(pool,invite))throw new InputError('邀请所需的权限已变更，请核对后重新邀请',410)
  const messageId=randomUUID()
  const code:unknown=invite.project_right
  const right=invite.handoff_source_id?'激活后接任项目所有者':isProjectRight(code)?PROJECT_RIGHTS[code].label:invite.access_mode==='edit'?'可编辑':'只读'
  await smtpRequest({
    host:saved.host,port:saved.port,tls:saved.tls,sender:saved.sender,username:saved.username,
    password:openPassword(saved.secret,team),activation:!!invite.activation_user_id,recipient:invite.email,
    messageId,team:invite.name,project:invite.project_name,handoff:!!invite.handoff_source_id,right,url:new URL('/invite#'+token,saved.public_url).href
  })
  await pool.query('UPDATE team_email_invites SET sent_at=now() WHERE id=$1',[invite.id])
  return messageId
}
