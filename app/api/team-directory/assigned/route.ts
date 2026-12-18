import type {NextRequest} from 'next/server'
import {teamApi,body,InputError,id} from '@/lib/server/teamApi'
import {previewRegistration,applyRegistration} from '@/lib/server/assignedRegistration'

export async function POST(req:NextRequest){
  const response=await teamApi(req,async(db,user)=>{
    if(req.headers.get('sec-fetch-site')==='cross-site'||
        req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
      throw new InputError('请从当前项目提交',403)
    const data=await body(req)
    const project=id(data.project)
    if(data.action==='preview'){
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      return previewRegistration(db,user,project)
    }
    if(data.action!=='apply')throw new InputError('请先预览任务成员')
    await db.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE')
    try{
      return await applyRegistration(db,user,project,data.proof,data.names)
    }catch(e){
      const code=(e as {code?:string}).code
      if(code&&['23505','40001','40P01','55P03'].includes(code))
        throw new InputError('姓名或分配已变化，请刷新预览后重试',409)
      throw e
    }
  })
  response.headers.set('Cache-Control','private, no-store')
  return response
}
