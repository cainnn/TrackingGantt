import {includesBenefit,benefitMessage} from '@/lib/subscription'
import {NextRequest,NextResponse} from 'next/server'
import bcrypt from 'bcryptjs'
import pool from '@/lib/db'
import {body,InputError,label} from '@/lib/server/teamApi'
import {teamSession} from '@/lib/server/teamSession'
import {invitationScope,inviteDigest} from '@/lib/server/teamInvites'
import {resolveInvitedTasks} from '@/lib/server/taskInvitations'
import { conversionSource, convertResource } from '@/lib/server/convertResource'
import {reservedUsername} from '@/lib/server/accountScope'
import {checkHandoffInvite,finishInvitedHandoff} from '@/lib/server/accountHandoff'

export async function POST(req:NextRequest) {
  const db=await pool.connect()
  try {
    const data=await body(req)
    if(typeof data.token!=='string'||!/^[\w-]{43}$/.test(data.token)) throw new InputError('邀请链接无效',404)
    const digest=inviteDigest(data.token)
    await db.query('BEGIN')
    const workspace=(await db.query(`SELECT t.id,t.name,s.plan FROM teams t JOIN team_subscriptions s ON s.team_id=t.id JOIN team_email_invites i ON t.id=i.team_id
      WHERE i.digest=$1 AND team_has_access(t.id) AND i.status='pending' AND i.expires_at>now() FOR UPDATE OF t`,[digest])).rows[0]
    const invite=(await db.query("SELECT i.*,p.name AS project_name FROM team_email_invites i LEFT JOIN projects p ON p.id=i.project_id WHERE digest=$1 AND status='pending' AND expires_at>now() FOR UPDATE OF i",[digest])).rows[0]
    if(!workspace||!invite) throw new InputError('邀请已失效，请联系团队管理员重新邀请',410)
    if (invite.project_id && !(await db.query('SELECT id FROM projects WHERE id=$1 AND team_id=$2 AND archived_at IS NULL FOR UPDATE', [invite.project_id, workspace.id])).rowCount) {
      throw new InputError('受邀项目目前不可用，请联系团队管理员', 410)
    }
    const scope=await invitationScope(db,invite)
    if (!scope) throw new InputError('邀请所需的权限或任务已更改，请联系管理员重新邀请',410)
    if(invite.conversion_resource_id&&!includesBenefit(workspace.plan,'conversion'))throw new InputError(benefitMessage('conversion'),403)
    const source=invite.conversion_resource_id?await conversionSource(db,invite.project_id,invite.conversion_resource_id):null
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[invite.email])
    const accounts=(await db.query('SELECT id,username,password_hash,pending_activation,(must_change_password OR assigned_initial_password) AS initial_password,disabled_at FROM users WHERE lower(trim(email))=$1 FOR UPDATE',[invite.email])).rows
    if(accounts.length>1) throw new InputError('此邮箱关联了多个历史账号，请联系管理员确认邮箱',409)
    const existing=accounts[0]
    if(existing?.disabled_at) throw new InputError('此账号已停用，请联系管理员',403)
    if(existing?.initial_password)throw new InputError('请先登录并修改初始密码，再接受邀请',409)
    const activation=!!invite.activation_user_id
    if(activation){
      if(!existing?.pending_activation || existing.id!==invite.activation_user_id || !invite.project_id || source) {
        throw new InputError('激活链接已失效，请联系项目管理员',410)
      }
      // An activation link authenticates the preallocated identity only.
      // Never restore a revoked membership or a role that has changed.
      const grant=(await db.query(`SELECT pm.access_mode,pm.project_right
        FROM project_memberships pm JOIN team_members tm ON tm.user_id=pm.user_id AND tm.team_id=$1
        WHERE pm.project_id=$2 AND pm.user_id=$3 FOR UPDATE OF pm`,
        [workspace.id,invite.project_id,existing.id])).rows[0]
      if(!grant)throw new InputError('项目权限已撤销，请联系项目管理员',410)
      Object.assign(invite,grant)
    }else if(existing?.pending_activation){
      throw new InputError('请先通过原项目的激活链接设置密码，再接受这份邀请',409)
    }
    const handoff=invite.handoff_source_id ? await checkHandoffInvite(db,invite,existing?.id) : null
    if(data.action==='preview'){
      await db.query('COMMIT')
      return NextResponse.json({ok:true,value:{team:workspace.name,project:invite.project_name,projectId:invite.project_id,email:invite.email,existing:!!existing&&!activation,
        ...(activation&&{activation:true,username:existing.username}),...(handoff&&{handoff:true}),
        ...(scope.tasks.length&&{taskCount:scope.tasks.filter(t=>t.eligible).length,
          suggestedName:scope.tasks.find(t=>t.eligible)?.recipient}),
        projectRight:handoff?'admin':invite.project_right??invite.access_mode,accountRole:invite.account_role,conversion:source?.name}})
    }
    if(handoff&&data.acceptOwnership!==true)throw new InputError('请确认接管该项目')
    if(data.action!=='accept'||typeof data.password!=='string'||!data.password||data.password.length>256) throw new InputError('请输入密码')
    let userId=existing?.id
    if(activation){
      const result=await db.query(`UPDATE users SET password_hash=$1,pending_activation=false,pending_created_by=NULL,updated_at=now()
        WHERE id=$2 AND pending_activation AND lower(trim(email))=$3`,[await bcrypt.hash(data.password,10),userId,invite.email])
      if(!result.rowCount)throw new InputError('此账号已激活，请直接登录',409)
    }else if(existing){
      if(!(await bcrypt.compare(data.password,existing.password_hash))) throw new InputError('账号密码不正确',403)
    }else{
      const username=label(data.username,50)
      if(reservedUsername(username)) throw new InputError('该用户名不可用')
      userId=(await db.query("INSERT INTO users(username,email,password_hash,role) VALUES($1,$2,$3,'admin') RETURNING id",[username,invite.email,await bcrypt.hash(data.password,10)])).rows[0].id
    }
    if(!activation)await db.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[workspace.id,userId,invite.project_id?'member':invite.account_role])
    if(!activation && invite.project_id) await db.query('INSERT INTO project_memberships(project_id,user_id,access_mode,project_right) SELECT id,$2,$3,$5 FROM projects WHERE id=$1 AND team_id=$4 ON CONFLICT DO NOTHING',[invite.project_id,userId,invite.access_mode,workspace.id,invite.project_right])
    await db.query("UPDATE team_email_invites SET status='accepted' WHERE id=$1",[invite.id])
    if(scope.tasks.length)await resolveInvitedTasks(db,invite.project_id,invite.id,scope.tasks,userId)
    if(handoff)await finishInvitedHandoff(db,invite,handoff)
    if(source) await convertResource(db,invite.project_id,source.id,userId)
    const response=await teamSession(db,req,userId,workspace.id)
    await db.query('COMMIT')
    return response
  }catch(e){
    await db.query('ROLLBACK').catch(()=>{})
    const error=e instanceof InputError?e:(e as {code?:string}).code==='23505'?new InputError('用户名或邮箱已被使用',409):new InputError('接受邀请失败，请稍后再试',500)
    return NextResponse.json({ok:false,error:error.message},{status:error.status})
  }finally{db.release()}
}
