import { NextRequest, NextResponse } from 'next/server'
import {reservedUsername} from '@/lib/server/accountScope'
import bcrypt from 'bcryptjs'
import pool from '@/lib/db'
import {createTeam,teamSession} from '@/lib/server/teamSession'
import { success, failure } from '@/lib/result'

export async function POST(req: NextRequest) {
  const body = await req.json()
  const { username, email, password } = body as {
    username?: string
    email?: string
    password?: string
  }

  if (typeof username !== 'string' || !username.trim() || typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
    return NextResponse.json(failure('username, email and password are required', 400), { status: 400 })
  }

  if (reservedUsername(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return NextResponse.json(failure('请使用有效邮箱和非保留用户名', 400), { status: 400 })
  }

  const userRole = 'admin'
  const passwordHash = await bcrypt.hash(password, 10)

  const db=await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await db.query(
      'INSERT INTO users (username, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, username, email, role, created_at',
      [username.trim(), email.trim(), passwordHash, userRole]
    )
    const user = result.rows[0]
    const team=await createTeam(db,user.id,user.username+' 的团队')
    const response=await teamSession(db,req,user.id,team,201)
    await db.query('COMMIT')
    return response
  } catch (err: unknown) {
    await db.query('ROLLBACK')
    const pgErr = err as { code?: string }
    if (pgErr.code === '23505') {
      return NextResponse.json(failure('Username or email already exists', 409), { status: 409 })
    }
    console.error(err)
    return NextResponse.json(failure('Server error', 500), { status: 500 })
  } finally {db.release()}
}
