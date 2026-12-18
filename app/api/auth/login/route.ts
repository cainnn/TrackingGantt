import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import pool from '@/lib/db'
import {teamSession} from '@/lib/server/teamSession'
import { failure } from '@/lib/result'
import { firstPasswordError } from '@/lib/firstPassword'
import { InputError } from '@/lib/server/teamApi'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null) ?? {}
    const { login, password } = body as { login?: string; password?: string }

    if (typeof login!=='string' || !login.trim() || typeof password!=='string' || !password) {
      return NextResponse.json(failure('username/email and password are required', 400), { status: 400 })
    }

    const result = await pool.query(
      `SELECT id,username,email,password_hash,role,must_change_password,(email=$1 OR lower(username)=lower($1)) AS direct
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

    // Explicit reset requests still require a replacement. Ordinary assigned
    // members use the regular login path, including on their first visit.
    const changing=body.newPassword!==undefined
    if(user.must_change_password && !changing) {
      return NextResponse.json({...failure('首次登录，请先设置个人密码',428),mustChangePassword:true},
        {status:428,headers:{'Cache-Control':'private, no-store'}})
    }
    if(changing && !user.must_change_password){
      return NextResponse.json(failure('初始密码已失效，请重新登录',409),{status:409})
    }
    let newHash:string|undefined
    if(changing){
      if(req.headers.get('sec-fetch-site')==='cross-site' ||
          req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'){
        return NextResponse.json(failure('请从登录页面提交新密码',403),{status:403})
      }
      const error=firstPasswordError(user.username,password,body.newPassword)
      if(error)return NextResponse.json(failure(error,400),{status:400})
      newHash=await bcrypt.hash(body.newPassword,10)
    }

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? req.headers.get('x-real-ip')
      ?? 'unknown'
    const userAgent = req.headers.get('user-agent') ?? null
    const client=await pool.connect()
    try{
      await client.query('BEGIN')
      // Do not race a password reset, suspension, concurrent first sign-in or rename.
      const validNow=await client.query(`SELECT id FROM users WHERE id=$1 AND password_hash=$2
        AND username=$3 AND must_change_password=$4 AND disabled_at IS NULL AND NOT pending_activation
        FOR UPDATE`,[user.id,user.password_hash,user.username,user.must_change_password])
      if(!validNow.rowCount)throw new InputError('账号已变更，请重新登录',409)
      if(newHash)await client.query(`UPDATE users SET password_hash=$2,must_change_password=false,assigned_initial_password=false,
        session_version=session_version+1,updated_at=now() WHERE id=$1`,[user.id,newHash])
      const response=await teamSession(client,req,user.id)
      await client.query('INSERT INTO login_logs (user_id, ip, user_agent) VALUES ($1, $2, $3)',[user.id,ip,userAgent])
      await client.query('COMMIT')
      response.headers.set('Cache-Control','private, no-store')
      return response
    }catch(error){
      await client.query('ROLLBACK').catch(()=>{})
      throw error
    }finally{client.release()}
  } catch (err) {
    if(err instanceof InputError)return NextResponse.json(failure(err.message,err.status),{status:err.status})
    const msg = err instanceof Error ? err.message : 'Unknown error'
    const isDbError = /connect|ECONNREFUSED|password|database/i.test(msg)
    console.error('Login transaction failed', (err as {code?:string})?.code||'unknown')
    return NextResponse.json(
      failure(isDbError ? '数据库连接失败，请确认 PostgreSQL 已启动且已执行 migrate' : '登录服务暂时不可用，请稍后重试', 500),
      { status: 500 }
    )
  }
}
