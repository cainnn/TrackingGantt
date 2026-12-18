import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser, requireAdministrator } from '@/lib/middleware'
import { isUuid, projectAccessSql } from '@/lib/projectAccessPolicy'
import { success, failure } from '@/lib/result'

export async function GET(req: NextRequest) {
  const auth = await getAuthUser(req)
  const block = requireAdministrator(auth)
  if (!auth.ok || block) return block!
  try {
    const access = projectAccessSql(auth.value, 1, 'manage')
    const result = await pool.query(`
      SELECT p.id, p.name, p.user_id, COALESCE(o.creator_name,u.username) AS creator_name, u.username AS owner_name,
        ARRAY(SELECT pm.user_id FROM project_memberships pm WHERE pm.project_id = p.id) AS member_ids
      FROM projects p JOIN users u ON u.id = p.user_id LEFT JOIN project_original_creators o ON o.project_id=p.id
      WHERE ${access.sql} ORDER BY p.created_at DESC, p.id
    `,access.values)
    return NextResponse.json(success(result.rows))
  } catch (error) {
    console.error('Load project memberships failed:', error)
    return NextResponse.json(failure('加载项目关联失败', 500), { status: 500 })
  }
}

async function changeMembership(req: NextRequest, associate: boolean) {
  const auth = await getAuthUser(req)
  const block = requireAdministrator(auth)
  if (!auth.ok || block) return block!
  const body = await req.json().catch(() => null)
  if (!isUuid(body?.userId) || !isUuid(body?.projectId)) {
    return NextResponse.json(failure('请提供有效的用户和项目 ID', 400), { status: 400 })
  }
  const { userId, projectId } = body as { userId: string; projectId: string }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Lock the target user while checking their role and updating an association.
    const user = await client.query(`SELECT u.role,(u.must_change_password OR u.assigned_initial_password) AS initial_password FROM users u WHERE u.id=$1 AND u.disabled_at IS NULL AND (u.role='administrator' OR EXISTS
        (SELECT 1 FROM team_members m WHERE m.user_id=u.id AND m.team_id=$2)) FOR UPDATE`,[userId,auth.value.teamId])
    const access = projectAccessSql(auth.value, 2, 'manage')
    const project = await client.query(`SELECT p.id FROM projects p WHERE p.id=$1 AND (${access.sql}) FOR SHARE OF p`,[projectId,...access.values])
    if (!user.rows.length || !project.rows.length) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('用户或项目不存在，请刷新后重试', 404), { status: 404 })
    }
    if (user.rows[0].role === 'administrator') {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('系统管理员不能在此更改自己的项目授权', 400), { status: 400 })
    }
    if (associate) {
      if(user.rows[0].initial_password){
        await client.query('ROLLBACK')
        return NextResponse.json(failure('此账号仍使用初始密码，请在项目「人员」中按受限成员添加',409),{status:409})
      }
      await client.query('INSERT INTO project_memberships (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [projectId, userId])
    } else {
      await client.query('DELETE FROM project_memberships WHERE project_id = $1 AND user_id = $2', [projectId, userId])
    }
    await client.query('COMMIT')
    return NextResponse.json(success({ userId, projectId, associated: associate }))
  } catch (error) {
    await client.query('ROLLBACK')
    console.error('Update project membership failed:', error)
    return NextResponse.json(failure('保存项目关联失败，请重试', 500), { status: 500 })
  } finally {
    client.release()
  }
}

export async function POST(req: NextRequest) { return changeMembership(req, true) }
export async function DELETE(req: NextRequest) { return changeMembership(req, false) }
