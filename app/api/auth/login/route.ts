import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import pool from '@/lib/db'
import {teamSession} from '@/lib/server/teamSession'
import { failure } from '@/lib/result'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { login, password } = body as { login?: string; password?: string }

    if (typeof login!=='string' || !login.trim() || typeof password!=='string' || !password) {
      return NextResponse.json(failure('username/email and password are required', 400), { status: 400 })
    }

    const result = await pool.query(
      `SELECT id,username,email,password_hash,role,(email=$1 OR lower(username)=lower($1)) AS direct
       FROM users WHERE NOT pending_activation AND disabled_at IS NULL AND (lower(trim(email))=lower($1) OR lower(username)=lower($1))
       ORDER BY (email=$1) DESC, (lower(username)=lower($1)) DESC LIMIT 2`,
      [login.trim()]
    )

    // Preserve exact legacy email logins. A case-insensitive email alone
    // cannot select among multiple historical accounts.
    if (!result.rows.length || (result.rows.length>1 && !result.rows[0].direct)) {
      return NextResponse.json(failure('Invalid credentials', 401), { status: 401 })
    }

    const user = result.rows[0]
    const valid = await bcrypt.compare(password, user.password_hash)

    if (!valid) {
      return NextResponse.json(failure('Invalid credentials', 401), { status: 401 })
    }

    // Record login log
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? req.headers.get('x-real-ip')
      ?? 'unknown'
    const userAgent = req.headers.get('user-agent') ?? null
    await pool.query(
      'INSERT INTO login_logs (user_id, ip, user_agent) VALUES ($1, $2, $3)',
      [user.id, ip, userAgent]
    )

    return await teamSession(pool,req,user.id)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown error'
    const isDbError = /connect|ECONNREFUSED|password|database/i.test(msg)
    return NextResponse.json(
      failure(isDbError ? '数据库连接失败，请确认 PostgreSQL 已启动且已执行 migrate' : msg, 500),
      { status: 500 }
    )
  }
}
