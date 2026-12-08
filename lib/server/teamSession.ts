import type {PoolClient} from 'pg'
import {NextRequest,NextResponse} from 'next/server'
import {signToken} from '../auth'
import {InputError} from './teamApi'
export async function teamSession(db:Pick<PoolClient,'query'>,req:NextRequest,userId:string,team:string|null=null,status=200) {
  const {rows:[user]}=await db.query(`SELECT u.id,u.username,u.email,t.id AS "teamId",t.name AS "teamName",m.role AS "teamRole",
    CASE WHEN m.role IN ('owner','manager') THEN 'administrator' WHEN m.role='viewer' THEN 'view' ELSE 'admin' END AS role
    FROM users u JOIN team_members m ON m.user_id=u.id JOIN teams t ON t.id=m.team_id WHERE u.id=$1
    AND ($2::uuid IS NULL OR t.id=$2) ORDER BY COALESCE(t.id=u.last_team_id,false) DESC,t.legacy DESC,m.joined_at,t.id LIMIT 1`,[userId,team])
  if (!user) throw new InputError('无权进入该团队',403)
  if(team)await db.query('UPDATE users SET last_team_id=$2 WHERE id=$1',[userId,team])
  const token=signToken({userId,username:user.username,role:user.role,teamId:user.teamId})
  const response=NextResponse.json({ok:true,value:{user,token}},{status})
  response.cookies.set('token',token,{httpOnly:true,sameSite:'lax',secure:req.headers.get('x-forwarded-proto')==='https',maxAge:604800})
  return response
}
export async function createTeam(db:PoolClient,user:string,name:string) {
  const {rows:[team]}=await db.query('INSERT INTO teams(name) VALUES($1) RETURNING id',[name])
  await db.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'owner')",[team.id,user])
  return team.id as string
}
