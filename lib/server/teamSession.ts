import type {PoolClient} from 'pg'
import {NextRequest,NextResponse} from 'next/server'
import {signToken} from '../auth'
import {accountScope,accountDetails} from './accountScope'
import {InputError} from './teamApi'
export async function teamSession(db:Pick<PoolClient,'query'>,req:NextRequest,userId:string,team:string|null=null,status=200) {
  const {rows:[user]}=await db.query(`${accountScope} ORDER BY COALESCE(t.id=u.last_team_id,false) DESC,t.legacy DESC,m.joined_at,t.id LIMIT 1`,[userId,team])
  if (!user) throw new InputError('无权进入该团队',403)
  if(team)await db.query('UPDATE users SET last_team_id=$2 WHERE id=$1',[userId,team])
  const token=signToken({userId,username:user.username,role:user.role,teamId:user.teamId,sessionVersion:user.sessionVersion})
  const response=NextResponse.json({ok:true,value:{user:accountDetails(user),token}},{status})
  response.cookies.set('token',token,{httpOnly:true,sameSite:'lax',secure:req.headers.get('x-forwarded-proto')==='https',maxAge:604800})
  return response
}
export async function createTeam(db:PoolClient,user:string,name:string) {
  const {rows:[team]}=await db.query('INSERT INTO teams(name) VALUES($1) RETURNING id',[name])
  await db.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'owner')",[team.id,user])
  return team.id as string
}
