import {NextRequest,NextResponse} from 'next/server'
import pool from '@/lib/db'
import {getAuthUser} from '@/lib/middleware'
import {getAccessibleProject} from '@/lib/projectAccess'
import {body,InputError,label,teamApi} from '@/lib/server/teamApi'
import { managesProjectPeople, managesWorkspace } from '@/lib/server/projectMembers'
import { PROJECT_RIGHTS, isProjectRight } from '@/lib/projectRights'
import {emailAddress,inviteDigest,canHonorInvitation} from '@/lib/server/teamInvites'
import {openPassword,sealPassword,smtpRequest} from '@/lib/server/teamMail'

export function GET(req:NextRequest){
  return teamApi(req,async(db,user)=>{
    if(user.role!=='administrator')throw new InputError('仅超级管理员可配置邮箱',403)
    const settings=(await db.query('SELECT sender,username,host,port,tls,public_url FROM team_mail_settings WHERE team_id=$1',[user.teamId])).rows[0]??null
    if(req.nextUrl.searchParams.has('defaults')) {
      const from=process.env.TEAM_MAIL_SENDER?.trim()??''
      return {settings,defaultSender:emailAddress(from)?from:''}
    }
    return settings
  })
}
export async function POST(req:NextRequest){
  const auth=await getAuthUser(req)
  if(!auth.ok)return NextResponse.json(auth,{status:auth.code??401})
  const user=auth.value,team=user.teamId
  try{
    if(!team||user.shareProjectId)throw new InputError('需要团队账号',403)
    const data=await body(req)
    if(user.role==='view' || (user.role!=='administrator' && data.action!=='send'))throw new InputError('权限不足',403)
    const saved=(await pool.query('SELECT * FROM team_mail_settings WHERE team_id=$1',[team])).rows[0]
    if(data.action==='save'){
      const host=label(data.host,253),username=label(data.username,254),sender=label(data.sender,254)
      if(!/^[a-z\d.-]+$/i.test(host)||!emailAddress(sender)||!Number.isInteger(data.port)||data.port<1||data.port>65535||!['implicit','starttls'].includes(data.tls))throw new InputError('SMTP 地址、端口、邮箱或 TLS 类型无效')
      const publicUrl=URL.canParse(data.public_url)?new URL(data.public_url):null
      if(!publicUrl||!['https:','http:'].includes(publicUrl.protocol)||publicUrl.username||publicUrl.password)throw new InputError('请输入有效的网站公开地址')
      const password=data.password
      if(typeof password!=='string'||password.length>1024)throw new InputError('邮箱密码无效')
      if(!password&&(!saved||saved.host!==host||saved.username!==username||saved.port!==data.port||saved.tls!==data.tls))throw new InputError('首次配置或更换服务器与账号时，请重新输入密码')
      const result=await pool.query(`INSERT INTO team_mail_settings(team_id,sender,username,host,port,tls,public_url,secret)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(team_id) DO UPDATE SET sender=excluded.sender,username=excluded.username,host=excluded.host,
        port=excluded.port,tls=excluded.tls,public_url=excluded.public_url,secret=excluded.secret WHERE team_mail_settings.secret IS NOT DISTINCT FROM $9`,
        [team,sender,username,host,data.port,data.tls,publicUrl.origin,password?sealPassword(password,team):saved.secret,saved?.secret??null])
      if(!result.rowCount)throw new InputError('配置已更改，请刷新后重试',409)
    }else{
      if(!saved)throw new InputError('请先配置团队发件邮箱',409)
      const payload:Record<string,unknown>={host:saved.host,port:saved.port,tls:saved.tls,sender:saved.sender,username:saved.username,password:openPassword(saved.secret,team)}
      let sentId:string|undefined
      if(data.action==='send'){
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
        sentId=invite.id
        const code:unknown=invite.project_right
        const right=isProjectRight(code)?PROJECT_RIGHTS[code].label:invite.access_mode==='edit'?'可编辑':'只读'
        Object.assign(payload,{activation:!!invite.activation_user_id,recipient:invite.email,team:invite.name,project:invite.project_name,right,url:new URL('/invite#'+data.token,saved.public_url).href})
      } else if(data.action!=='verify')throw new InputError('未知操作')
      await smtpRequest(payload)
      if(sentId)await pool.query('UPDATE team_email_invites SET sent_at=now() WHERE id=$1',[sentId])
    }
    return NextResponse.json({ok:true,value:true})
  }catch(e){
    const error=e instanceof InputError?e:new InputError('邮箱操作失败，请检查设置',500)
    return NextResponse.json({ok:false,error:error.message},{status:error.status})
  }
}
