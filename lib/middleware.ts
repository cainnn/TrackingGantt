import { type NextRequest, NextResponse } from 'next/server'
import { verifyToken, type JwtPayload } from './auth'
import { type Result, failure } from './result'
import pool from './db'
import { accountScope, accountDetails } from './server/accountScope'
import { settleRenewal } from './server/subscriptionStore'
import { benefitMessage, includesBenefit, routeBenefit, subscriptionSummary } from './subscription'
import { isUuid, projectAccessSql } from './projectAccessPolicy'
import { projectAccessModeSql } from './projectAccess'
import { projectViewStatus } from './projectViewer'

export async function getAuthUser(req: NextRequest): Promise<Result<JwtPayload>> {
  const cookie = req.cookies.get('token')?.value
  const header = req.headers.get('authorization')?.replace('Bearer ', '')
  const token = header ?? cookie

  if (!token) {
    return failure('Unauthorized', 401)
  }

  const auth = verifyToken(token)
  if (!auth.ok) return auth
  if (!isUuid(auth.value.userId)) return failure('Unauthorized', 401)
  if (!auth.value.shareProjectId) {
    try {
      const result = await pool.query(`${accountScope} AND ($2::uuid IS NOT NULL OR t.legacy)`, [auth.value.userId, auth.value.teamId ?? null])
      const user = result.rows[0]
      if (!user || (auth.value.sessionVersion ?? 0) !== user.sessionVersion ||
          !['administrator', 'admin', 'view'].includes(user.role)) return failure('Unauthorized', 401)
      if(user.viewProjectId){
        const status=projectViewStatus(user.viewProjectId,req.method,req.nextUrl.pathname,req.nextUrl.searchParams)
        if(status!==200)return failure(status===404?'项目不存在或无权访问':'项目查看账号只可查看绑定的项目',status)
      }
      let {subscription}=accountDetails(user)
      if (subscription.autoRenew && subscription.daysLeft===0) subscription=await settleRenewal(user.teamId)
      if(subscription.expired && !['/api/auth/session','/api/auth/password','/api/subscription','/api/teams'].includes(req.nextUrl.pathname)) {
        return failure('工作区会员已到期，请在「会员与订阅」中恢复使用',402)
      }
      const required=routeBenefit(req.nextUrl.pathname)
      if(required && !includesBenefit(subscription.plan,required))return failure(benefitMessage(required),403)
      return { ok: true, value: { userId: auth.value.userId, username: user.username, role: user.role, teamId:user.teamId,
        sessionVersion:user.sessionVersion,teamRole:user.teamRole,viewProjectId:user.viewProjectId??undefined,subscription } }
    } catch (error) {
      console.error('Authentication lookup failed:', error)
      return failure('数据库连接失败', 500)
    }
  }
  if (!isUuid(auth.value.shareProjectId)) return failure('Unauthorized', 401)

  // Project routes enforce the share scope through projectAccessSql. Do not
  // mistake a task/version ID later in the path for a different project ID.
  const blockedPaths = ['/api/projects', '/api/users']
  if (blockedPaths.some(path => req.nextUrl.pathname === path || (path === '/api/users' && req.nextUrl.pathname.startsWith(`${path}/`)))) {
    return failure('分享会话仅限当前项目', 403)
  }
  // A previously issued share token must stop working at the same instant as
  // the workspace, even if the browser still has time left on its token.
  try {
    const {rows:[s]}=await pool.query(`SELECT s.plan,s.ends_at,s.auto_renew,statement_timestamp() AS now
      FROM projects p JOIN team_subscriptions s ON s.team_id=p.team_id
      WHERE p.id=$1 AND p.archived_at IS NULL AND team_has_access(p.team_id)`,[auth.value.shareProjectId])
    if(!s) return failure('此分享暂不可用',410)
    return {ok:true,value:{...auth.value,subscription:subscriptionSummary(s.plan,s.ends_at,s.auto_renew,s.now)}}
  } catch(error) {
    console.error('Share availability check failed',error)
    return failure('无法核对分享状态',500)
  }
}

/** 检查写权限，view 用户返回 403 响应，admin/administrator 返回 null（放行） */
export function requireWrite(auth: Result<JwtPayload>): NextResponse | null {
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  if (auth.value.role === 'view') {
    return NextResponse.json(failure('只读用户无权执行此操作', 403), { status: 403 })
  }
  return null
}

/** 检查是否为 administrator 角色 */
export function requireAdministrator(auth: Result<JwtPayload>): NextResponse | null {
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  if (auth.value.shareProjectId || auth.value.role !== 'administrator') {
    return NextResponse.json(failure('仅超级管理员可执行此操作', 403), { status: 403 })
  }
  return null
}

export async function requireProjectWrite(auth: Result<JwtPayload>, projectId: string) {
  const denied = requireWrite(auth)
  if (denied || !auth.ok) return denied
  if (!isUuid(projectId)) return NextResponse.json(failure('项目不存在',404),{status:404})
  const access = projectAccessSql(auth.value, 2, 'scoped')
  const mode = projectAccessModeSql(auth.value, access.values.length + 2)
  const grant = (await pool.query(`SELECT ${mode.sql} FROM projects p WHERE p.id=$1 AND (${access.sql})`,
    [projectId, ...access.values, ...mode.values])).rows[0]
  if (!grant) return NextResponse.json(failure('项目不存在或无权访问',404),{status:404})
  if (grant.project_access!=='edit') return NextResponse.json(failure('此项目仅授予查看权限',403),{status:403})
  return null
}
