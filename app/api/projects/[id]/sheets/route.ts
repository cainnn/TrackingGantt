import { type NextRequest, NextResponse } from 'next/server'
import { body, InputError, teamApi } from '@/lib/server/teamApi'
import { changeProjectSheet, readProjectSheets } from '@/lib/server/projectSheets'
import { SheetError } from '@/lib/sheets/model'

type Params={params:Promise<{id:string}>}

async function handle(req:NextRequest,{params}:Params) {
  const {id}=await params
  const response=await teamApi(req,async(db,user)=>{
    if(req.method==='GET'||req.method==='HEAD')return readProjectSheets(db,user,id,req.nextUrl.searchParams)
    if(req.headers.get('sec-fetch-site')==='cross-site'||
      req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
      throw new InputError('请通过项目共享表格提交',403)
    if(Number(req.headers.get('content-length'))>5_000_000)throw new InputError('本次修改过大，请分批提交',413)
    try{
      const result=await changeProjectSheet(db,user,id,await body(req))
      if(typeof result==='object'&&'conflict' in result)
        return NextResponse.json({ok:false,error:'其他成员修改了相同单元格',...result},{status:409})
      return result
    }catch(error){
      if(error instanceof SheetError)throw new InputError(error.message,error.status)
      throw error
    }
  })
  response.headers.set('Cache-Control','private, no-store')
  return response
}
export {handle as GET,handle as POST}
