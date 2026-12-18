import type {NextRequest} from 'next/server'
import {body,id,InputError,teamApi} from '@/lib/server/teamApi'
import {manageProjectViewer,projectViewer} from '@/lib/server/projectViewer'

export async function GET(req:NextRequest){
  const response=await teamApi(req,(db,user)=>projectViewer(db,user,id(req.nextUrl.searchParams.get('project'))))
  response.headers.set('Cache-Control','private, no-store')
  return response
}

export async function POST(req:NextRequest){
  const response=await teamApi(req,async(db,user)=>{
    if(req.headers.get('sec-fetch-site')==='cross-site'||
       req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
      throw new InputError('请通过项目的人员页面提交',403)
    return manageProjectViewer(db,user,await body(req))
  })
  response.headers.set('Cache-Control','private, no-store')
  return response
}
