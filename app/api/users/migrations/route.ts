import type {NextRequest} from 'next/server'
import {teamApi,body,InputError,id} from '@/lib/server/teamApi'
import {migrationDetails} from '@/lib/server/accountInventory'
import {readMigration,prepareMigration} from '@/lib/server/accountMigration'

export async function GET(req:NextRequest) {
  const result=await teamApi(req,async(db,user)=>{
    if(user.role!=='administrator')throw new InputError('仅超级管理员可查看账号迁移',403)
    return migrationDetails(db,user,id(req.nextUrl.searchParams.get('source')))
  })
  result.headers.set('Cache-Control','private, no-store')
  return result
}

export async function POST(req:NextRequest) {
  const result=await teamApi(req,async(db,user)=>{
    if(user.role!=='administrator')throw new InputError('仅超级管理员可操作账号迁移',403)
    if(req.headers.get('sec-fetch-site')==='cross-site' ||
        req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
      throw new InputError('请从当前工作区提交迁移请求',403)
    const data=await body(req)
    if(data.action!=='preview'&&data.action!=='apply')throw new InputError('请先预览迁移')
    const apply=data.action==='apply'
    await db.query(apply?'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE':'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    try {
      return await prepareMigration(db,user,readMigration(data.request),apply,data.proof,data.confirmation)
    } catch(e) {
      const code=(e as {code?:string}).code
      if(code==='23505')throw new InputError('用户名、邮箱或邀请已有变更，请重新核对',409)
      if(code==='40001'||code==='40P01'||code==='55P03')throw new InputError('数据正被其他人修改，请刷新重新预览',409)
      throw e
    }
  })
  result.headers.set('Cache-Control','private, no-store')
  return result
}
