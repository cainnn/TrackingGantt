import {NextRequest,NextResponse} from 'next/server'
import pool from '@/lib/db'
import {getAuthUser} from '@/lib/middleware'
import {body,InputError,teamApi} from '@/lib/server/teamApi'
import {sendInvitation} from '@/lib/server/sendInvitation'
import {emailAddress} from '@/lib/server/teamInvites'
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
    if(data.action!=='send'){
      const saved=(await pool.query('SELECT * FROM team_mail_settings WHERE team_id=$1',[team])).rows[0]
      const value=await mailAdminAction(team,data,saved)
      return NextResponse.json({ok:true,value},{headers:{'Cache-Control':'no-store'}})
    }
    await sendInvitation(user,data.token)
    return NextResponse.json({ok:true,value:true})
  }catch(e){
    const error=e instanceof InputError?e:new InputError('邮箱操作失败，请检查设置',500)
    return NextResponse.json({ok:false,error:error.message},{status:error.status})
  }
}
