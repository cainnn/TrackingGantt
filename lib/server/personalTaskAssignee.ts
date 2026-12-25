import type {PoolClient} from 'pg'
import type {JwtPayload} from '../auth'
import type {CreatedPersonalTask,NewAssignee,PersonalAssignee} from '../personalTask'
import type {TaskMeta} from '../projectWorkspace'
import {reservedUsername} from './accountScope'
import {id,InputError,label} from './teamApi'
import {emailAddress,invitationScope,issueInviteRecord} from './teamInvites'
import {personAllocation,personalRoster} from './taskInvitations'

type Target = {userId:string;invite?:never} | {invite:NewAssignee|{id:string};userId?:never}
type Assignment = {
  meta:TaskMeta
  result:Pick<CreatedPersonalTask,'assignee'|'invitation'>
  recipient:string
}

export function taskTarget(input:Record<string,unknown>,actor:string):Target {
  if(input.invite===undefined)return {userId:input.assigneeId===undefined?actor:id(input.assigneeId).toLowerCase()}
  if(input.assigneeId!==undefined||!input.invite||typeof input.invite!=='object'||Array.isArray(input.invite))
    throw new InputError('请选择一位责任人或邀请新成员。')
  const values=input.invite as Record<string,unknown>
  if(Object.keys(values).length===1&&'id' in values)return {invite:{id:id(values.id).toLowerCase()}}
  if(Object.keys(values).some(k=>!['name','email'].includes(k)))throw new InputError('请只填写受邀人的姓名和邮箱。')
  const name=label(values.name,50),email=label(values.email,254).toLowerCase()
  if(reservedUsername(name)||/[\u0000-\u001f\u007f@]/u.test(name))throw new InputError('请填写有效姓名，不能使用系统保留名称或邮箱。')
  if(!emailAddress(email))throw new InputError('请填写有效的邀请邮箱。')
  return {invite:{name,email}}
}

export async function assignmentFor(db:PoolClient,user:JwtPayload,project:string,target:Target,
  self:{username:string;display_name:string|null}):Promise<Assignment> {
  if(!target.invite) {
    const mine=target.userId===user.userId
    const member:PersonalAssignee|undefined=mine?
      {id:user.userId,username:self.username,...(self.display_name&&{displayName:self.display_name})}:
      (await personalRoster(db,project)).find(m=>m.id===target.userId)
    if(!member)throw new InputError('该责任人已不在本项目中或无权承担任务，请重新选择。',409)
    return {meta:{people:[personAllocation(member)]},result:mine?{}:{assignee:member},
      recipient:mine?'自己':member.displayName||member.username}
  }

  // The caller already holds the team and project locks. Never create a login,
  // reserve an existing identity, or reveal a workspace directory by email.
  if(!user.teamId)throw new InputError('请先选择工作区。',403)
  const invite=target.invite
  const existing='id' in invite
  const prior=(await db.query(`SELECT *,expires_at>now() AS live FROM team_email_invites
    WHERE team_id=$1 AND project_id=$2 AND status='pending'
      AND (email=$3 OR (id=$4 AND invited_by=$5)) FOR UPDATE`,
    [user.teamId,project,existing?null:invite.email,existing?invite.id:null,user.userId])).rows[0]
  const email=existing?prior?.email:invite.email
  const member=await db.query(`SELECT 1 FROM users u JOIN project_memberships m ON u.id=m.user_id
    WHERE m.project_id=$1 AND lower(trim(u.email))=$2`,[project,email])
  if(member.rowCount)throw new InputError('这个邮箱已加入项目，请直接选择项目成员。',409)
  if(prior){
    // Only the same author may add work to their own live invitation. Do not
    // rotate a token that may already have been sent, or expose it again.
    const scope=prior.live&&prior.invited_by===user.userId?await invitationScope(db,prior):null
    const name=scope?.tasks.find(t=>t.eligible)?.recipient
    if(!name||(!existing&&invite.name!==name))
      throw new InputError('该邮箱已有邀请，请先接受，或联系项目管理员更新或撤销原邀请。',409)
    return {meta:{people:[],pendingAssignee:{inviteId:prior.id,name}},recipient:name,
      result:{invitation:{name,mailReady:false}}}
  }
  if(existing)throw new InputError('邀请状态已变化，请重新选择责任人。',409)
  const {name}=invite
  const {id:inviteId,link}=await issueInviteRecord(db,user.teamId,project,email,'member',
    {mode:'view',right:'limited'},user.userId)
  const origin=(await db.query('SELECT public_url FROM team_mail_settings WHERE team_id=$1',[user.teamId])).rows[0]?.public_url
  return {meta:{people:[],pendingAssignee:{inviteId,name}},recipient:name,
    result:{invitation:{name,link:origin?{...link,origin}:link,mailReady:!!origin}}}
}

/** A retry cannot change the recipient, mint a new link, or reveal an old one. */
export async function repeatAssignment(db:PoolClient,user:JwtPayload,project:string,target:Target,
  meta:TaskMeta,boundInvite:string|null):Promise<Assignment['result']> {
  const invalid=new InputError('任务责任人或邀请已变化，请刷新后核对任务。',409)
  if(target.invite) {
    const invite=target.invite
    const prior='id' in invite
    if(!boundInvite||boundInvite!==meta.pendingAssignee?.inviteId||
      (prior?invite.id!==boundInvite:invite.name!==meta.pendingAssignee.name)||
      !(await db.query(`SELECT 1 FROM team_email_invites WHERE id=$1 AND project_id=$2 AND invited_by=$3
        AND ($4::text IS NULL OR email=$4) AND status='pending' AND expires_at>now()`,
        [boundInvite,project,user.userId,prior?null:invite.email])).rowCount)
      throw invalid
    return {invitation:{name:meta.pendingAssignee.name,mailReady:false}}
  }
  const person=meta?.people?.[0]
  if(boundInvite||!person||meta.people?.length!==1||person.userId!==target.userId)throw invalid
  if(target.userId===user.userId)return {}
  const assignee=(await personalRoster(db,project)).find(m=>m.id===target.userId)
  if(!assignee)throw invalid
  return {assignee}
}
