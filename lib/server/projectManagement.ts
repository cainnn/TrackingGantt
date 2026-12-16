import type { NextRequest } from 'next/server'
import type { PoolClient } from 'pg'
import type { JwtPayload } from '../auth'
import { isUuid, projectAccessSql } from '../projectAccessPolicy'
import { lockPlan, PLAN_REVISION_HEADER, readPlanState } from './planRevision'
import { InputError, teamApi } from './teamApi'

type Admin = JwtPayload & { teamId: string }

/** Project creation, templates, archiving and deletion all use the same team-scoped grant. */
export function projectAdminApi(req: NextRequest, run: (db: PoolClient, user: Admin) => Promise<unknown>) {
  return teamApi(req, (db, user) => {
    if (user.role !== 'administrator' || !user.teamId) throw new InputError('仅超级管理员可管理项目和模板', 403)
    return run(db, { ...user, teamId: user.teamId })
  })
}

export async function lockManagedProject(db: PoolClient, user: Admin, projectId: string, archived = false) {
  if (!isUuid(projectId)) throw new InputError('项目不存在或无权访问', 404)
  await lockPlan(db, projectId)
  const access = projectAccessSql(user, 2, 'manage', archived ? 'archived' : 'active')
  const { rows: [project] } = await db.query(
    `SELECT p.id, p.name, p.archived_at, p.time_granularity FROM projects p
     WHERE p.id=$1 AND (${access.sql}) FOR UPDATE OF p`, [projectId, ...access.values])
  if (!project) throw new InputError(archived ? '未找到该归档项目，请刷新后重试' : '项目不存在、已归档或无权访问', 404)
  return project
}

/** Use only a saved, server-side plan. The browser confirms the name and the exact revision it saw. */
export async function confirmedProjectPlan(db: PoolClient, req: NextRequest, project: { id: string; name: string }, name: unknown) {
  const revision = req.headers.get(PLAN_REVISION_HEADER)
  if (!revision) throw new InputError('请先核对最新保存的项目计划', 428)
  if (name !== project.name) throw new InputError('项目名称已变化，请刷新后重新确认', 409)
  const plan = await readPlanState(db, project.id)
  if (revision !== plan.revision) throw new InputError('计划已经变化，请关闭对话框并核对最新内容后再试', 409)
  return plan
}
