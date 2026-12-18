import {randomBytes} from 'node:crypto'
import type {PoolClient} from 'pg'
import type {JwtPayload} from '../auth'
import type {EnrollmentResult} from '../projectEnrollment'
import {grantFor, type ProjectGrant} from '../projectRights'
import {reservedUsername} from './accountScope'
import {managesProjectPeople,managesWorkspace} from './projectMembers'
import {id,InputError,label} from './teamApi'
import {emailAddress,issueInvite} from './teamInvites'

type Project = ProjectGrant & {id:string;user_id:string}
type Recipient = {
  id:string;username:string;email:string|null;pending_activation:boolean;initial_password:boolean
  pending_created_by:string|null;team_role:string|null;role:string;disabled_at?:Date|null
}

function assertManager(user:JwtPayload,project:Project) {
  if(!user.teamId || !managesProjectPeople(user,project)) throw new InputError('需要项目人员管理权限',403)
}

async function sendableLink(db:PoolClient,user:JwtPayload,project:Project,member:string) {
  const row=(await db.query(`SELECT u.email,u.pending_created_by,pm.access_mode,pm.project_right
    FROM users u JOIN team_members tm ON tm.user_id=u.id AND tm.team_id=$1
    JOIN project_memberships pm ON pm.user_id=u.id AND pm.project_id=$2
    WHERE u.id=$3 AND u.pending_activation FOR UPDATE OF u`,[user.teamId,project.id,member])).rows[0]
  if(!row) throw new InputError('成员已激活或已离开项目，请刷新成员列表',409)
  if(row.pending_created_by!==user.userId&&!managesWorkspace(user)) {
    throw new InputError('请由最初添加该成员的人或工作区管理员生成激活链接',403)
  }
  const link=await issueInvite(db,user.teamId!,project.id,row.email,'member',
    {mode:row.access_mode,right:row.project_right},user.userId,null,member)
  const origin=(await db.query('SELECT public_url FROM team_mail_settings WHERE team_id=$1',[user.teamId])).rows[0]?.public_url
  return {links:[origin?{...link,origin}:link],mailReady:!!origin}
}

export async function renewActivation(db:PoolClient,user:JwtPayload,project:Project,member:string,ownership=false) {
  assertManager(user,project)
  if(!ownership&&(await db.query(`SELECT 1 FROM team_email_invites WHERE activation_user_id=$1
    AND handoff_source_id IS NOT NULL AND status='pending'`,[member])).rowCount) {
    throw new InputError('该账号有项目交接邀请，请在超级管理中心的「账号迁移」中重新生成',409)
  }
  return sendableLink(db,user,project,member)
}

// Both the directory and the task picker call this inside their own transaction.
// The caller locks the workspace first, then the project. An existing grant
// (including a viewer grant) is never promoted by an assignment.
export async function enrollProjectMember(db:PoolClient,user:JwtPayload,project:Project,input:unknown):Promise<EnrollmentResult> {
  assertManager(user,project)
  if(!input||typeof input!=='object'||Array.isArray(input))throw new InputError('请填写成员信息')
  const values=input as Record<string,unknown>
  const grant=grantFor(values.access??'limited')
  if(!grant || values.access==='edit')throw new InputError('请选择项目权限')
  const team=user.teamId!
  let recipient:Recipient
  let created=false
  const source=`SELECT u.id,u.username,u.email,u.pending_activation,(u.must_change_password OR u.assigned_initial_password) AS initial_password,u.pending_created_by,u.disabled_at,tm.role AS team_role,u.role
    FROM users u LEFT JOIN team_members tm ON tm.user_id=u.id AND tm.team_id=$1`
  if(values.memberId!==undefined) {
    if(values.name!==undefined||values.email!==undefined)throw new InputError('请选已有成员或填写新成员信息')
    recipient=(await db.query(source+' WHERE u.id=$2 AND tm.user_id IS NOT NULL',[team,id(values.memberId)])).rows[0]
    if(!recipient)throw new InputError('成员已不在当前工作区，请重新选择',409)
  } else {
    const name=label(values.name,50),email=label(values.email,254).toLowerCase()
    if(reservedUsername(name)||/[\u0000-\u001f\u007f@]/u.test(name))throw new InputError('请填写有效姓名，不能使用系统保留名称或邮箱')
    if(!emailAddress(email))throw new InputError('请填写有效邮箱')
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[email])
    const existing=await db.query<Recipient>(source+' WHERE lower(trim(u.email))=$2',[team,email])
    if(existing.rows.length>1)throw new InputError('此邮箱关联多个历史账号，请联系管理员核对',409)
    recipient=existing.rows[0]
    if(recipient && !recipient.team_role) {
      throw new InputError('此邮箱需要本人接受邀请。请在「人员 → 邀请成员」中发送项目邀请，接受后再分配。',409)
    }
    if(!recipient) {
      // A display name is not an identity. An unrelated person with the
      // same name keeps their login, grants, assignments and password.
      for(let attempt=0;attempt<4;attempt++) {
        const username=attempt===0?name:Array.from(name).slice(0,43).join('')+'·'+randomBytes(3).toString('hex')
        recipient=(await db.query<Recipient>(`INSERT INTO users (username,email,password_hash,role,pending_activation,pending_created_by)
          VALUES($1,$2,'!activation-required','admin',true,$3) ON CONFLICT DO NOTHING
          RETURNING id,username,email,pending_activation,(must_change_password OR assigned_initial_password) AS initial_password,pending_created_by,'member' AS team_role,role`,
          [username,email,user.userId])).rows[0]
        if(recipient)break
      }
      if(!recipient)throw new InputError('创建账号时发生冲突，请核对姓名和邮箱',409)
      await db.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')",[team,recipient.id])
      created=true
    }
  }
  if(recipient.disabled_at)throw new InputError('该成员已停用，请选择其他成员',409)
  if(recipient.initial_password&&grant.right!=='limited')throw new InputError('使用初始密码的成员仅可授予受限成员权限',409)
  if(recipient.role==='administrator'&&recipient.team_role!=='owner')throw new InputError('请选择当前工作区成员',403)
  // A workspace viewer sees the entire project when added as read-only.
  // Matching an email must not silently widen an assigned-only request.
  if(recipient.team_role==='viewer' && (grant.mode!=='view'||grant.right!==null)) {
    throw new InputError('这是工作区只读成员。若允许查看全部项目任务，请明确选择「只读」。',409)
  }
  const inserted=await db.query(`INSERT INTO project_memberships(project_id,user_id,access_mode,project_right)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING user_id`,
    [project.id,recipient.id,grant.mode,grant.right])
  const invitation=created?await sendableLink(db,user,project,recipient.id):{links:[],mailReady:false}
  return {member:{id:recipient.id,username:recipient.username,pending:recipient.pending_activation},
    created,joined:!!inserted.rowCount,...invitation}
}
