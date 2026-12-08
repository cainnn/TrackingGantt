import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser, requireWrite } from '@/lib/middleware'
import { projectAccessSql } from '@/lib/projectAccessPolicy'
import { validatePortfolio } from '@/lib/portfolio'
import { success, failure } from '@/lib/result'

export async function GET(req: NextRequest) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  if (auth.value.shareProjectId) return NextResponse.json(failure('分享会话不可访问项目组合', 403), { status: 403 })
  try {
    const access = projectAccessSql(auth.value, 3)
    const rows = (await pool.query(`SELECT f.*, ARRAY(SELECT pp.project_id FROM portfolio_projects pp JOIN projects p ON p.id=pp.project_id WHERE pp.portfolio_id=f.id AND (${access.sql})) AS project_ids FROM portfolios f WHERE f.user_id=$1 AND f.team_id=$2 ORDER BY f.created_at DESC`, [auth.value.userId, auth.value.teamId, ...access.values])).rows
    return NextResponse.json(success(rows))
  } catch (error) { console.error('List portfolios failed:', error); return NextResponse.json(failure('加载项目组合失败，请确认数据库迁移已执行', 500), { status: 500 }) }
}
export async function POST(req: NextRequest) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const block = requireWrite(auth); if (block) return block
  if (auth.value.shareProjectId) return NextResponse.json(failure('无权创建项目组合', 403), { status: 403 })
  let body
  try { body = validatePortfolio(await req.json()) } catch (e) { return NextResponse.json(failure((e as Error).message, 400), { status: 400 }) }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const access = projectAccessSql(auth.value, 2)
    const allowed = (await client.query(`SELECT p.id FROM projects p WHERE p.id=ANY($1::uuid[]) AND (${access.sql}) FOR SHARE`, [body.projectIds, ...access.values])).rows
    if (allowed.length !== body.projectIds.length) { await client.query('ROLLBACK'); return NextResponse.json(failure('部分项目不存在或无权访问', 403), { status: 403 }) }
    const row = (await client.query('INSERT INTO portfolios(user_id,name,description,team_id) VALUES($1,$2,$3,$4) RETURNING *', [auth.value.userId, body.name, body.description, auth.value.teamId])).rows[0]
    for (const id of body.projectIds) await client.query('INSERT INTO portfolio_projects VALUES($1,$2)', [row.id, id])
    await client.query('COMMIT')
    return NextResponse.json(success({ ...row, project_ids: body.projectIds }), { status: 201 })
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); console.error('Create portfolio failed:', error); return NextResponse.json(failure('创建组合失败', 500), { status: 500 }) } finally { client.release() }
}
