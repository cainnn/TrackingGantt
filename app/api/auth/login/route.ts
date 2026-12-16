import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import pool from '@/lib/db'
import {teamSession} from '@/lib/server/teamSession'
import { success, failure } from '@/lib/result'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { login, password } = body as { login?: string; password?: string }

    if (!login || !password) {
      return NextResponse.json(failure('username/email and password are required', 400), { status: 400 })
    }

    const result = await pool.query(
      'SELECT id, username, email, password_hash, role FROM users WHERE NOT pending_activation AND (email = $1 OR LOWER(username) = LOWER($1))',
      [login]
    )

    if (result.rows.length === 0) {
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
