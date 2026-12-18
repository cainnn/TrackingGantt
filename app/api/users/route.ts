import { NextRequest, NextResponse } from 'next/server'
import {reservedUsername} from '@/lib/server/accountScope'
import bcrypt from 'bcryptjs'
import pool from '@/lib/db'
import { getAuthUser, requireAdministrator } from '@/lib/middleware'
import { isUuid } from '@/lib/projectAccessPolicy'
import { success, failure } from '@/lib/result'

function serverError(error: unknown) {
  console.error('User management failed:', error)
  return NextResponse.json(failure('用户操作失败，请重试', 500), { status: 500 })
}

export async function GET(req: NextRequest) {
  const auth = await getAuthUser(req)
  const block = requireAdministrator(auth)
  if (!auth.ok || block) return block!
  try {
    const all = req.nextUrl.searchParams.get('scope') === 'all'
    const result = await pool.query(`SELECT u.id,u.username,coalesce(u.email,'') AS email,(u.must_change_password OR u.assigned_initial_password) AS "firstLogin",u.display_name AS "displayName",u.disabled_at IS NOT NULL AS disabled,
      u.merged_into AS "mergedInto",u.created_at,u.role,u.pending_activation AS pending,m.role AS team_role
      FROM users u LEFT JOIN team_members m ON m.user_id=u.id AND m.team_id=$1
      WHERE u.view_project_id IS NULL AND ($2 OR m.user_id IS NOT NULL OR u.role='administrator') ORDER BY u.created_at,u.id`,[auth.value.teamId,all])
    return NextResponse.json(success(result.rows))
  } catch (error) { return serverError(error) }
}

export async function POST(req: NextRequest) {
  const auth = await getAuthUser(req)
  const block = requireAdministrator(auth)
  if (!auth.ok || block) return block!
  const body = await req.json().catch(() => null)
  if (!body || typeof body.username !== 'string' || typeof body.email !== 'string' || typeof body.password !== 'string') {
    return NextResponse.json(failure('用户名、邮箱和密码不能为空', 400), { status: 400 })
  }
  const username = body.username.trim()
  const email = body.email.trim()
  const password = body.password as string
  const role = body.role ?? 'admin'
  if (!username || username.length > 50 || reservedUsername(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) {
    return NextResponse.json(failure('请填写有效的用户名和邮箱（请选择非保留用户名）', 400), { status: 400 })
  }
  if (!password) {
    return NextResponse.json(failure('密码不能为空', 400), { status: 400 })
  }
  if (!['admin', 'view'].includes(role)) {
    return NextResponse.json(failure('请选择普通用户或只读用户', 400), { status: 400 })
  }
  try {
    const passwordHash = await bcrypt.hash(password, 10)
    const result = await pool.query(
      `WITH u AS (INSERT INTO users (username,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING *),
       m AS (INSERT INTO team_members(team_id,user_id,role) SELECT $5,id,CASE WHEN role='view' THEN 'viewer' ELSE 'member' END FROM u)
       SELECT id,username,email,role,created_at FROM u`,
      [username,email,passwordHash,role,auth.value.teamId],
    )
    return NextResponse.json(success(result.rows[0]), { status: 201 })
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      return NextResponse.json(failure('用户名或邮箱已存在', 409), { status: 409 })
    }
    return serverError(error)
  }
}

export async function PUT(req: NextRequest) {
  const auth = await getAuthUser(req)
  const block = requireAdministrator(auth)
  if (!auth.ok || block) return block!
  const body = await req.json().catch(() => null)
  if (!isUuid(body?.userId) || typeof body?.password !== 'string' || !body.password) {
    return NextResponse.json(failure('请提供有效的用户 ID 和新密码', 400), { status: 400 })
  }
  try {
    const passwordHash = await bcrypt.hash(body.password, 10)
    const result = await pool.query(
      `UPDATE users u SET password_hash=$1,assigned_initial_password=false,session_version=session_version+1,updated_at=CURRENT_TIMESTAMP WHERE u.id=$2 AND u.view_project_id IS NULL AND NOT u.pending_activation AND u.disabled_at IS NULL RETURNING u.id`,
      [passwordHash,body.userId],
    )
    if (!result.rowCount) return NextResponse.json(failure('用户不存在或尚未通过邀请链接激活', 404), { status: 404 })
    return NextResponse.json(success({ message: '密码已更新' }))
  } catch (error) { return serverError(error) }
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuthUser(req)
  const block = requireAdministrator(auth)
  if (!auth.ok || block) return block!
  const body = await req.json().catch(() => null)
  if (!isUuid(body?.userId)) return NextResponse.json(failure('请提供有效的用户 ID', 400), { status: 400 })
  if (auth.ok && auth.value.userId === body.userId) {
    return NextResponse.json(failure('不能删除自己的账号', 400), { status: 400 })
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const user = await client.query(`SELECT role FROM users WHERE id=$1 AND view_project_id IS NULL FOR UPDATE`,[body.userId])
    if (!user.rows.length || user.rows[0].role === 'administrator') {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('用户不存在或为受保护的管理员账号', 400), { status: 400 })
    }
    // projects.user_id currently cascades on deletion: never delete a creator's projects implicitly.
    const owned = await client.query('SELECT id FROM projects WHERE user_id = $1 LIMIT 1', [body.userId])
    if (owned.rows.length) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('该用户仍有创建的项目，不能删除账号；可在项目关联中移除访问权限', 409), { status: 409 })
    }
    if ((await client.query("SELECT 1 FROM team_members WHERE user_id=$1 AND role='owner' LIMIT 1",[body.userId])).rowCount) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('该账号仍是团队所有者', 409), { status: 409 })
    }
    if ((await client.query(`SELECT 1 FROM account_migrations WHERE source_id=$1 OR target_id=$1
          UNION ALL SELECT 1 FROM project_original_creators WHERE creator_id=$1 LIMIT 1`,[body.userId])).rowCount) {
      await client.query('ROLLBACK')
      return NextResponse.json(failure('此账号关联迁移历史，请保留账号并使用停用功能',409),{status:409})
    }
    await client.query('DELETE FROM users WHERE id = $1', [body.userId])
    await client.query('COMMIT')
    return NextResponse.json(success({ message: '用户已删除' }))
  } catch (error) {
    await client.query('ROLLBACK')
    return serverError(error)
  } finally { client.release() }
}
