import { NextRequest, NextResponse } from 'next/server'
import type { PoolClient } from 'pg'
import pool from '../db'
import { getAuthUser, requireWrite } from '../middleware'
import type { JwtPayload } from '../auth'
import { projectAccessModeSql } from '../projectAccess'
import type { ProjectGrant } from '../projectRights'
import { isUuid, projectAccessSql } from '../projectAccessPolicy'
import { isViewerAssignmentError, viewerAssignmentError } from '../projectViewer'

export class InputError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}
export function id(value: unknown): string {
  if (!isUuid(value)) throw new InputError('请选择有效项目或记录')
  return value
}
export function label(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || value.includes('\0')) throw new InputError('名称或内容长度无效')
  return value.trim()
}
export function amount(value: unknown, max = 100000000): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max || Math.abs(value * 100 - Math.round(value * 100)) > 0.00001) throw new InputError('数值超出范围或超过两位小数')
  return value
}
export async function body(req: NextRequest) {
  const value = await req.json().catch(() => null)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('请求内容无效')
  return value
}
export async function teamApi(req: NextRequest, handler: (db: PoolClient, user: JwtPayload) => Promise<unknown>, membershipAction = false) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const write = req.method !== 'GET'
  if (auth.value.shareProjectId) return NextResponse.json({ok:false,error:'分享会话仅限项目计划'}, {status:403})
  if (write && !membershipAction) { const block = requireWrite(auth); if (block) return block }
  let db: PoolClient | undefined
  try {
    db = await pool.connect()
    await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const result = await handler(db, auth.value)
    await db.query('COMMIT')
    return result instanceof Response ? result : NextResponse.json({ ok:true, value:result })
  } catch (error) {
    if (db) await db.query('ROLLBACK').catch(() => {})
    if (isViewerAssignmentError(error)) return NextResponse.json({ok:false,error:viewerAssignmentError}, {status:409})
    if ((error as {constraint?:string}).constraint==='team_seats_limit') return NextResponse.json({ok:false,error:'团队可用席位不足'}, {status:409})
    if (error instanceof InputError) return NextResponse.json({ok:false,error:error.message}, {status:error.status})
    console.error('Team workspace request failed', req.nextUrl.pathname, error)
    return NextResponse.json({ok:false,error:'工作区请求失败，请检查服务和数据库迁移'}, {status:500})
  } finally { db?.release() }
}
export async function projectScope(db: PoolClient, user: JwtPayload, projectId: string, lock = false, visibility: 'full'|'scoped' = 'full') {
  const access = projectAccessSql(user, 2, visibility)
  const mode = projectAccessModeSql(user, access.values.length + 2)
  const found = await db.query<ProjectGrant & {id:string;user_id:string}>(
    `SELECT p.id,p.user_id,${mode.sql} FROM projects p WHERE p.id=$1 AND (${access.sql}) ${lock?'FOR UPDATE OF p':''}`,
    [id(projectId), ...access.values, ...mode.values])
  const project=found.rows[0]
  if (!project) throw new InputError('项目不存在或无权访问',404)
  // Scoped writes have their own task and action checks, never general edit access.
  if (lock && visibility === 'full' && (user.role==='view' || project.project_access!=='edit')) throw new InputError('此项目仅授予查看权限',403)
  return project
}
