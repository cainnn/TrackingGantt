import type {NextRequest} from 'next/server'
import bcrypt from 'bcryptjs'
import {canManageOwnPassword,firstPasswordError} from '@/lib/firstPassword'
import {body,InputError,teamApi} from '@/lib/server/teamApi'
import {teamSession} from '@/lib/server/teamSession'

export function POST(req:NextRequest) {
  // Personal read-only members can manage their own credentials. Share links,
  // the demo and project-wide logins must never change a common password.
  return teamApi(req,async(db,user)=>{
    if(!canManageOwnPassword(user.username,user.viewProjectId))
      throw new InputError('此账号的密码由管理员管理',403)
    if(req.headers.get('sec-fetch-site')==='cross-site'||
       req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
      throw new InputError('请从账户设置提交密码',403)
    const data=await body(req)
    const {currentPassword,newPassword}=data
    if(Object.keys(data).some(k=>k!=='currentPassword'&&k!=='newPassword')||
       typeof currentPassword!=='string'||!currentPassword||typeof newPassword!=='string')
      throw new InputError('请填写本人当前密码和新密码')
    const issue=firstPasswordError(user.username,currentPassword,newPassword)
    if(issue)throw new InputError(issue)
    const suffix=process.env.ASSIGNED_PASSWORD_SUFFIX
    if(suffix&&newPassword.trim().toLowerCase()===(user.username+suffix).toLowerCase())
      throw new InputError('请勿将初始密码用作新密码')

    const {rows:[account]}=await db.query(`SELECT password_hash FROM users
      WHERE id=$1 AND session_version=$2 AND username=$3 AND NOT pending_activation
        AND NOT must_change_password AND disabled_at IS NULL AND view_project_id IS NULL`,
      [user.userId,user.sessionVersion,user.username])
    if(!account)throw new InputError('账号已变更，请重新登录',409)
    if(!await bcrypt.compare(currentPassword,account.password_hash))
      throw new InputError('当前密码不正确')

    // Compare and swap after bcrypt, so two tabs cannot both succeed and
    // a concurrent administrative reset or suspension wins over stale input.
    const hash=await bcrypt.hash(newPassword,10)
    const result=await db.query(`UPDATE users SET password_hash=$4,assigned_initial_password=false,
      session_version=session_version+1,updated_at=now()
      WHERE id=$1 AND session_version=$2 AND password_hash=$3 AND username=$5
        AND NOT pending_activation AND NOT must_change_password
        AND disabled_at IS NULL AND view_project_id IS NULL`,
      [user.userId,user.sessionVersion,account.password_hash,hash,user.username])
    if(!result.rowCount)throw new InputError('账号已变更，请重新登录',409)

    const response=await teamSession(db,req,user.userId,user.teamId)
    response.headers.set('Cache-Control','private, no-store')
    return response
  },true)
}
