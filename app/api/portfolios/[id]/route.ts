import { annotateAssignmentStatus } from '@/lib/server/assignmentStatus'
import { NextRequest, NextResponse } from 'next/server'
import { attachLoadData } from '@/lib/server/loadProjects'
import { projectAccessModeSql } from '@/lib/projectAccess'
import { visibleMeta } from '@/lib/server/scopedProject'
import pool from '@/lib/db'
import { getAuthUser, requireWrite } from '@/lib/middleware'
import { isUuid, projectAccessSql } from '@/lib/projectAccessPolicy'
import { validatePortfolio } from '@/lib/portfolio'
import { success, failure } from '@/lib/result'
type Params = { params: Promise<{ id: string }> }
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const { id } = await params
  if (auth.value.shareProjectId || !isUuid(id)) return NextResponse.json(failure('无权访问组合', 404), { status: 404 })
  const client = await pool.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const portfolio = (await client.query('SELECT * FROM portfolios WHERE id=$1 AND user_id=$2 AND team_id=$3', [id, auth.value.userId,auth.value.teamId])).rows[0]
    if (!portfolio) { await client.query('ROLLBACK'); return NextResponse.json(failure('组合不存在', 404), { status: 404 }) }
    const access = projectAccessSql(auth.value, 2)
    const grants = projectAccessModeSql(auth.value,access.values.length+2)
    const projects = (await client.query(`SELECT p.*, w.task_meta, w.resources, ${grants.sql} FROM portfolio_projects pp JOIN projects p ON p.id=pp.project_id LEFT JOIN project_workspace w ON w.project_id=p.id WHERE pp.portfolio_id=$1 AND (${access.sql}) ORDER BY p.name`, [id, ...access.values,...grants.values])).rows
    const tasks = (await client.query('SELECT * FROM tasks WHERE project_id=ANY($1::uuid[]) AND is_deleted=false ORDER BY project_id,order_index', [projects.map(p => p.id)])).rows
    for(const p of projects)p.task_meta=visibleMeta(p.task_meta??{},p,auth.value.userId)
    await annotateAssignmentStatus(client,projects,new Set<string>(tasks.map(t=>t.id)))
    const allocations = await attachLoadData(client,auth.value,projects)
    await client.query('COMMIT')
    return NextResponse.json(success({ portfolio, projects, tasks, allocations }))
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); console.error('Load portfolio failed:', error); return NextResponse.json(failure('读取组合失败', 500), { status: 500 }) } finally { client.release() }
}
export async function PUT(req: NextRequest, ctx: Params) { return mutate(req, ctx, false) }
export async function DELETE(req: NextRequest, ctx: Params) { return mutate(req, ctx, true) }
async function mutate(req: NextRequest, { params }: Params, remove: boolean) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const block = requireWrite(auth); if (block) return block
  const { id } = await params
  if (auth.value.shareProjectId || !isUuid(id)) return NextResponse.json(failure('组合不存在', 404), { status: 404 })
  const payload = await req.json().catch(() => null)
  if (!payload || !Number.isSafeInteger(payload.revision)) return NextResponse.json(failure('组合版本无效', 400), { status: 400 })
  let body
  try { body = remove ? null : validatePortfolio(payload) } catch (e) { return NextResponse.json(failure((e as Error).message, 400), { status: 400 }) }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const old = (await client.query('SELECT * FROM portfolios WHERE id=$1 AND user_id=$2 AND team_id=$3 FOR UPDATE', [id, auth.value.userId,auth.value.teamId])).rows[0]
    if (!old) { await client.query('ROLLBACK'); return NextResponse.json(failure('组合不存在', 404), { status: 404 }) }
    if (old.revision !== payload.revision) { await client.query('ROLLBACK'); return NextResponse.json(failure('组合已更新，请重新加载后重试', 409), { status: 409 }) }
    if (remove) await client.query('DELETE FROM portfolios WHERE id=$1', [id])
    else if (body) {
      const access = projectAccessSql(auth.value, 2)
      const allowed = (await client.query(`SELECT p.id FROM projects p WHERE p.id=ANY($1::uuid[]) AND (${access.sql}) FOR SHARE`, [body.projectIds, ...access.values])).rows
      if (allowed.length !== body.projectIds.length) { await client.query('ROLLBACK'); return NextResponse.json(failure('部分项目不存在或无权访问', 403), { status: 403 }) }
      await client.query('UPDATE portfolios SET name=$2, description=$3, revision=revision+1 WHERE id=$1', [id, body.name, body.description])
      // Leave hidden links untouched when editing the visible part of a portfolio.
      await client.query(`DELETE FROM portfolio_projects pp USING projects p
        WHERE pp.portfolio_id=$1 AND p.id=pp.project_id AND (${access.sql})`, [id,...access.values])
      for (const projectId of body.projectIds) await client.query('INSERT INTO portfolio_projects VALUES($1,$2)', [id, projectId])
    }
    await client.query('COMMIT'); return NextResponse.json(success({ updated: true }))
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); console.error('Update portfolio failed:', error); return NextResponse.json(failure('保存组合失败', 500), { status: 500 }) } finally { client.release() }
}
