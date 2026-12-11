import type {NextRequest} from 'next/server'
import {teamApi,projectScope,id,amount,body,label,InputError} from '@/lib/server/teamApi'
import {issueInvite,emailAddress} from '@/lib/server/teamInvites'
import {RESOURCE_KINDS} from '@/lib/teamWorkspace'
import type {JwtPayload} from '@/lib/auth'

function manages(user:JwtPayload) {
  return user.role==='administrator'||user.teamRole==='owner'||user.teamRole==='manager'
}
export function GET(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const project=req.nextUrl.searchParams.get('project')
    if(project) await projectScope(db,user,id(project))
    const team=user.teamId
    const members=await db.query(`SELECT u.id,u.username,m.role,
      CASE WHEN $3 THEN u.email END AS email,
      CASE WHEN u.role='administrator' THEN 'edit' WHEN m.role='viewer' AND pm.user_id IS NOT NULL THEN 'view' ELSE pm.access_mode END AS access,
      u.role='administrator' AS super FROM team_members m JOIN users u ON u.id=m.user_id
      LEFT JOIN project_memberships pm ON pm.user_id=m.user_id AND pm.project_id=$2
      WHERE m.team_id=$1 ORDER BY u.username`,[team,project,manages(user)])
    const invites=manages(user)?(await db.query(`SELECT i.id,i.email,i.account_role,i.access_mode,i.project_id,p.name AS project_name,
      CASE WHEN i.expires_at<=now() THEN 'expired' ELSE i.status END AS status FROM team_email_invites i LEFT JOIN projects p ON p.id=i.project_id
      WHERE i.team_id=$1 AND i.status='pending' AND ($2::uuid IS NULL OR i.project_id=$2) ORDER BY i.expires_at DESC`,[team,project])).rows:[]
    const seats=(await db.query('SELECT * FROM team_seats($1)',[team])).rows[0]
    const resources=(await db.query('SELECT id,name,kind,rate::float8,capacity::float8,workdays FROM team_resources WHERE team_id=$1 ORDER BY name,id',[team])).rows
    const mailReady=!!(await db.query('SELECT 1 FROM team_mail_settings WHERE team_id=$1',[team])).rowCount
    return {mailReady,manage:manages(user),members:members.rows,invites,seats,resources}
  })
}
export function POST(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const data=await body(req), team=user.teamId!
    await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[team])
    if(user.role!=='administrator' && !(await db.query("SELECT 1 FROM team_members WHERE team_id=$1 AND user_id=$2 AND role IN ('owner','manager')",[team,user.userId])).rowCount) throw new InputError('需要团队管理员权限',403)
    const project=data.project?id(data.project):null
    if(project) await projectScope(db,user,project,true)
    const access=data.access??'edit'
    if(!['edit','view'].includes(access)) throw new InputError('无效项目权限')
    if(data.action==='seats'){
      if(user.role!=='administrator') throw new InputError('仅超级管理员可配置席位',403)
      const limit=data.limit
      if(limit!==null && (!Number.isSafeInteger(limit)||limit<1||limit>1000000)) throw new InputError('席位数无效')
      const count=(await db.query('SELECT active+reserved AS used FROM team_seats($1)',[team])).rows[0]
      if(limit!==null && limit<count.used) throw new InputError('席位数小于已使用及预留席位',409)
      await db.query('UPDATE teams SET seat_limit=$2 WHERE id=$1',[team,limit]);return true
    }
    if(data.action==='resource'){
      const {kind,workdays}=data
      if(typeof kind!=='string'||!Object.hasOwn(RESOURCE_KINDS,kind)||!Array.isArray(workdays)||!workdays.length||workdays.length>7||workdays.some(d=>!Number.isInteger(d)||d<0||d>6)||new Set(workdays).size!==workdays.length) throw new InputError('资源类型或工作日无效')
      const values=[team,label(data.name,100),kind,amount(data.rate),amount(data.capacity,24),workdays]
      if(data.resource){
        const result=await db.query('UPDATE team_resources SET name=$2,kind=$3,rate=$4,capacity=$5,workdays=$6 WHERE team_id=$1 AND id=$7 RETURNING id',[...values,id(data.resource)])
        if(!result.rowCount) throw new InputError('资源不存在',404)
      }else await db.query('INSERT INTO team_resources(team_id,name,kind,rate,capacity,workdays,creator_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[...values,user.userId])
      return true
    }
    if(data.action==='removeFromProject'){
      if(!project) throw new InputError('请选择项目')
      const member=id(data.member)
      const result=await db.query(`DELETE FROM project_memberships pm USING users u WHERE pm.user_id=u.id AND pm.project_id=$1
        AND pm.user_id=$2 AND pm.user_id<>$3 AND u.role<>'administrator'`,[project,member,user.userId])
      if(!result.rowCount)throw new InputError('无法移除此项目成员',409)
      return true
    }
    if(data.action==='grant'){
      if(!project||!Array.isArray(data.members)||!data.members.length||data.members.length>500) throw new InputError('请选择项目和成员')
      const ids=[...new Set(data.members.map(id))]
      const result=await db.query(`INSERT INTO project_memberships(project_id,user_id,access_mode)
        SELECT $2,user_id,$4 FROM team_members WHERE team_id=$1 AND user_id=ANY($3::uuid[])
        ON CONFLICT(project_id,user_id) DO UPDATE SET access_mode=excluded.access_mode`,[team,project,ids,access])
      if(result.rowCount!==ids.length) throw new InputError('请选择本团队的成员')
      return true
    }
    let emails:string[],role=data.role??'member',mode=access,target=project
    if(data.action==='revoke'||data.action==='renew'){
      const invite=(await db.query("SELECT * FROM team_email_invites WHERE id=$1 AND team_id=$2 AND status='pending' FOR UPDATE",[id(data.invite),team])).rows[0]
      if(!invite || (project && project!==invite.project_id)) throw new InputError('邀请不存在或已接受',404)
      if(invite.project_id && !project) await projectScope(db,user,invite.project_id,true)
      if(data.action==='revoke'){await db.query("UPDATE team_email_invites SET status='revoked' WHERE id=$1",[invite.id]);return true}
      emails=[invite.email];role=invite.account_role;mode=invite.access_mode;target=invite.project_id
    } else if(data.action==='invite'){
      emails=[...new Set(label(data.emails,15000).toLowerCase().split(/[\s,;，；]+/).filter(Boolean))]
      if(!emails.length||emails.length>50||emails.some(e=>!emailAddress(e))||!['manager','member'].includes(role)) throw new InputError('请输入有效邮箱，每次最多 50 个，并选择账户角色')
    } else throw new InputError('未知操作')
    const links:Awaited<ReturnType<typeof issueInvite>>[]=[]
    for(const email of emails){
      if(!target && (await db.query('SELECT 1 FROM users u JOIN team_members m ON m.user_id=u.id WHERE m.team_id=$1 AND lower(trim(u.email))=$2',[team,email])).rowCount) throw new InputError(email+' 已加入团队',409)
      links.push(await issueInvite(db,team,target,email,role,mode))
    }
    return {links}
  })
}
