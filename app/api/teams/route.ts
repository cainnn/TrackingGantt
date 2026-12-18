import type {NextRequest} from 'next/server'
import {randomBytes,createHash} from 'node:crypto'
import {teamApi,InputError,body,id,label} from '@/lib/server/teamApi'
import {managesWorkspace} from '@/lib/server/projectMembers'
import {createTeam,teamSession} from '@/lib/server/teamSession'
const digest=(secret:string)=>createHash('sha256').update(secret).digest('hex')
export function GET(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const teams=(await db.query(`SELECT t.id,t.name,COALESCE(m.role,'platform') AS role FROM teams t
      LEFT JOIN team_members m ON m.team_id=t.id AND m.user_id=$1
      WHERE $2 OR m.user_id IS NOT NULL ORDER BY t.name,t.id`,[user.userId,user.role==='administrator'])).rows
    const members=(await db.query(`SELECT u.id,u.username,m.role,u.pending_activation AS pending FROM team_members m JOIN users u ON u.id=m.user_id
      WHERE m.team_id=$1 AND u.disabled_at IS NULL AND ($2 OR m.user_id=$3) ORDER BY u.username`,[user.teamId,managesWorkspace(user),user.userId])).rows
    return {teams,members,current:user.teamId}
  })
}
export function POST(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const data=await body(req)
    if (data.action==='switch') return teamSession(db,req,user.userId,id(data.team))
    if (data.action==='create') {
      if (user.role==='view') throw new InputError('只读成员无法创建团队',403)
      return teamSession(db,req,user.userId,await createTeam(db,user.userId,label(data.name,100)))
    }
    if (data.action==='join') {
      const secret=label(data.code,100)
      const invite=(await db.query('DELETE FROM team_invites WHERE digest=$1 AND expires_at>now() AND team_has_access(team_id) RETURNING team_id,role',[digest(secret)])).rows[0]
      if (!invite) throw new InputError('邀请码已过期或已使用',404)
      if (!(await db.query('INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[invite.team_id,user.userId,invite.role])).rowCount) throw new InputError('你已加入该团队',409)
      return teamSession(db,req,user.userId,invite.team_id)
    }
    if(user.subscription?.expired && data.action!=='remove')throw new InputError('请先恢复会员',402)
    await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[user.teamId])
    if (user.role!=='administrator' && (data.action==='invite'||!['owner','manager'].includes(user.teamRole??''))) throw new InputError('仅超级管理员可管理团队人员',403)
    if (data.action==='invite') {
      if (!['member','viewer'].includes(data.role)) throw new InputError('邀请角色无效')
      const code=randomBytes(24).toString('base64url')
      await db.query("INSERT INTO team_invites(digest,team_id,role,expires_at) VALUES($1,$2,$3,now()+interval '7 days')",[digest(code),user.teamId,data.role])
      return {code}
    }
    const target=id(data.user)
    if (target===user.userId) throw new InputError('请由其他所有者管理自己的角色')
    const old=(await db.query('SELECT m.role,u.role AS account_role,u.pending_activation,(u.must_change_password OR u.assigned_initial_password) AS initial_password,u.email FROM team_members m JOIN users u ON u.id=m.user_id WHERE team_id=$1 AND user_id=$2 AND u.disabled_at IS NULL FOR UPDATE OF m',[user.teamId,target])).rows[0]
    if (!old || old.account_role==='administrator' || (old.role==='owner' && user.role!=='administrator')) throw new InputError('无法管理该成员',403)
    if (data.action==='role') {
      if(old.pending_activation)throw new InputError('请在成员激活账号后调整工作区角色',409)
      if(old.initial_password)throw new InputError('使用初始密码的成员暂不能调整工作区角色',409)
      if (!['member','viewer','manager'].includes(data.role)) throw new InputError('角色无效')
      await db.query('UPDATE team_members SET role=$3 WHERE team_id=$1 AND user_id=$2',[user.teamId,target,data.role])
    } else if(data.action==='remove'){
      await db.query('DELETE FROM project_memberships m USING projects p WHERE p.id=m.project_id AND p.team_id=$1 AND m.user_id=$2',[user.teamId,target])
      await db.query('DELETE FROM team_members WHERE team_id=$1 AND user_id=$2',[user.teamId,target])
      if(old.pending_activation){
        await db.query("UPDATE team_email_invites SET status='revoked' WHERE team_id=$1 AND email=$2 AND status='pending'",[user.teamId,old.email])
        await db.query(`DELETE FROM users u WHERE u.id=$1 AND u.pending_activation
          AND NOT EXISTS(SELECT FROM team_members m WHERE m.user_id=u.id)
          AND NOT EXISTS(SELECT FROM projects p WHERE p.user_id=u.id)`,[target])
      }else if (!(await db.query('SELECT 1 FROM team_members WHERE user_id=$1 LIMIT 1',[target])).rowCount) await createTeam(db,target,'个人工作区')
    } else throw new InputError('未知操作')
    return true
  },true)
}
