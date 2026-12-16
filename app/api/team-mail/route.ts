import {NextRequest,NextResponse} from 'next/server'
import pool from '@/lib/db'
import {getAuthUser} from '@/lib/middleware'
import {getAccessibleProject} from '@/lib/projectAccess'
import {body,InputError,teamApi} from '@/lib/server/teamApi'
import { managesProjectPeople, managesWorkspace } from '@/lib/server/projectMembers'
import { PROJECT_RIGHTS, isProjectRight } from '@/lib/projectRights'
import {emailAddress,inviteDigest,canHonorInvitation} from '@/lib/server/teamInvites'
import {openPassword,smtpRequest} from '@/lib/server/teamMail'
import {mailAdminAction,publicMailSettings} from '@/lib/server/teamMailAdmin'

export async function GET(req:NextRequest){
  const response=await teamApi(req,async(db,user)=>{
    if(user.role!=='administrator')throw new InputError('仅超级管理员可配置邮箱',403)
    const row=(await db.query(`SELECT sender,username,host,port,tls,public_url,revision,
      imap_host,imap_port,imap_tls,imap_username,test_id,test_at,test_state
      FROM team_mail_settings WHERE team_id=$1`,[user.teamId])).rows[0]
    const settings=row ? publicMailSettings(row) : null
    if(req.nextUrl.searchParams.has('defaults')) {
      const from=process.env.TEAM_MAIL_SENDER?.trim()??''
      return {settings,workspace:user.teamId,defaultSender:emailAddress(from)?from:''}
    }
    return settings
  })
  response.headers.set('Cache-Control','private, no-store')
  return response
}
export async function POST(req:NextRequest){
  const auth=await getAuthUser(req)
  if(!auth.ok)return NextResponse.json(auth,{status:auth.code??401})
  const user=auth.value,team=user.teamId
  try{
    if(!team||user.shareProjectId)throw new InputError('需要团队账号',403)
    if (req.headers.get('sec-fetch-site')==='cross-site' ||
        req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') {
      throw new InputError('请从当前工作区提交邮箱请求',403)
    }
    const data=await body(req)
    if(user.role==='view' || (user.role!=='administrator' && data.action!=='send'))throw new InputError('权限不足',403)
    const saved=(await pool.query('SELECT * FROM team_mail_settings WHERE team_id=$1',[team])).rows[0]
    if(data.action!=='send'){
      const value=await mailAdminAction(team,data,saved)
      return NextResponse.json({ok:true,value},{headers:{'Cache-Control':'no-store'}})
    }
    if(!saved)throw new InputError('请先配置团队发件邮箱',409)
    if(typeof data.token!=='string'||!/^[\w-]{43}$/.test(data.token))throw new InputError('邀请链接无效')
    const invite=(await pool.query(`SELECT i.id,i.team_id,i.email,i.project_id,i.invited_by,i.project_right,i.access_mode,i.activation_user_id,t.name,p.name AS project_name FROM team_email_invites i JOIN teams t ON i.team_id=t.id LEFT JOIN projects p ON p.id=i.project_id
      WHERE i.digest=$1 AND i.team_id=$2 AND i.status='pending' AND i.expires_at>now()`,[inviteDigest(data.token),team])).rows[0]
    if(!invite)throw new InputError('邀请链接已失效',410)
    const project=invite.project_id ? (await getAccessibleProject(invite.project_id,user)).rows[0]:null
    if(invite.project_id ? !project || !managesProjectPeople(user,project) : !managesWorkspace(user)) throw new InputError('无权发送此邀请',403)
    if(invite.activation_user_id) {
      const grant=(await pool.query(`SELECT m.access_mode,m.project_right FROM project_memberships m
        JOIN users u ON u.id=m.user_id AND u.pending_activation
        JOIN team_members tm ON tm.team_id=$1 AND tm.user_id=m.user_id
        WHERE m.project_id=$2 AND m.user_id=$3 AND lower(trim(u.email))=$4`,
        [team,invite.project_id,invite.activation_user_id,invite.email])).rows[0]
      if(!grant)throw new InputError('激活链接已失效',410)
      Object.assign(invite,grant)
    }
    if(!await canHonorInvitation(pool,invite))throw new InputError('邀请所需的权限已变更，请核对后重新邀请',410)
    const code:unknown=invite.project_right
    const right=isProjectRight(code)?PROJECT_RIGHTS[code].label:invite.access_mode==='edit'?'可编辑':'只读'
    await smtpRequest({
      host:saved.host,port:saved.port,tls:saved.tls,sender:saved.sender,username:saved.username,
      password:openPassword(saved.secret,team),activation:!!invite.activation_user_id,recipient:invite.email,
      team:invite.name,project:invite.project_name,right,url:new URL('/invite#'+data.token,saved.public_url).href
    })
    await pool.query('UPDATE team_email_invites SET sent_at=now() WHERE id=$1',[invite.id])
    return NextResponse.json({ok:true,value:true})
  }catch(e){
    const error=e instanceof InputError?e:new InputError('邮箱操作失败，请检查设置',500)
    return NextResponse.json({ok:false,error:error.message},{status:error.status})
  }
}
