import type { NextRequest } from 'next/server'
import { id, InputError, projectScope, teamApi } from '@/lib/server/teamApi'
import { dayNumber } from '@/lib/projectWorkspace'
import { virtualAllocations } from '@/lib/server/virtualAllocations'
import { resourceCost } from '@/lib/teamWorkspace'

export function GET(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const params=req.nextUrl.searchParams, project=id(params.get('project')), date=params.get('date')
    if (date!==null && (date.length!==10 || dayNumber(date)===null)) throw new InputError('状态日期无效')
    await projectScope(db,user,project)
    const costs:Record<string,number>={}, labor:Record<string,number>={}
    for(const a of await virtualAllocations(db,[project])){
      if (!a.task_id) continue
      costs[a.task_id]=(costs[a.task_id]??0)+Math.round(100*resourceCost(a.kind,a.rate,a.quantity))
      if(a.kind==='labor')labor[a.task_id]=(labor[a.task_id]??0)+a.quantity
    }
    const allTime=user.role==='administrator'
    const logged=await db.query<{task_id:string|null;minutes:number}>(`SELECT task_id,SUM(minutes)::float8 AS minutes FROM workspace_entries
      WHERE kind='time' AND project_id=$1 AND ($2::date IS NULL OR entry_date<=$2) AND ($3 OR user_id=$4) GROUP BY task_id`,[project,date,allTime,user.userId])
    return {allTime,costs,labor,minutes:Object.fromEntries(logged.rows.filter(r=>r.task_id).map(r=>[r.task_id,r.minutes])),
      projectMinutes:logged.rows.find(r=>r.task_id===null)?.minutes??0}
  })
}
