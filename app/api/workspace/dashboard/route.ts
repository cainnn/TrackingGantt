import { allowed } from '@/lib/server/benefits'
import type { NextRequest } from 'next/server'
import { id, InputError, projectScope, teamApi } from '@/lib/server/teamApi'
import { dayNumber } from '@/lib/projectWorkspace'
import { virtualAllocations } from '@/lib/server/virtualAllocations'
import { canViewAllProjects } from '@/lib/projectAccessPolicy'
import { canSeeBudget } from '@/lib/projectRights'
import { projectBudget } from '@/lib/projectBudget'

export function GET(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const params=req.nextUrl.searchParams, project=id(params.get('project')), date=params.get('date')
    if (date!==null && (date.length!==10 || dayNumber(date)===null)) throw new InputError('状态日期无效')
    const grant=await projectScope(db,user,project)
    const showCost=allowed(user,'budget') && canSeeBudget(grant.project_right)
    const allocations = await virtualAllocations(db,[project])
    const { rows: [state] } = await db.query(`SELECT p.project_settings,w.task_meta FROM projects p
      LEFT JOIN project_workspace w ON p.id=w.project_id WHERE p.id=$1`, [project])
    const { rows: tasks } = await db.query(`SELECT t.id,t.start_date,t.end_date,t.is_milestone FROM tasks t
      WHERE t.project_id=$1 AND NOT t.is_deleted AND NOT EXISTS (
        SELECT 1 FROM tasks c WHERE c.parent_id=t.id AND NOT c.is_deleted)`,[project])
    const { costs, labor } = projectBudget(tasks, state.task_meta ?? {}, state.project_settings, allocations)
    const allTime=allowed(user,'time') && canViewAllProjects(user)
    if(!allowed(user,'time'))return {allTime:false,showCost:false,costs:{},labor,allocations:[],minutes:{},projectMinutes:0}
    const logged=await db.query<{task_id:string|null;minutes:number}>(`SELECT task_id,SUM(minutes)::float8 AS minutes FROM workspace_entries
      WHERE kind='time' AND project_id=$1 AND ($2::date IS NULL OR entry_date<=$2) AND ($3 OR user_id=$4) GROUP BY task_id`,[project,date,allTime,user.userId])
    return {allTime,showCost,costs:showCost?costs:{},labor,allocations:showCost?allocations:[],minutes:Object.fromEntries(logged.rows.filter(r=>r.task_id).map(r=>[r.task_id,r.minutes])),
      projectMinutes:logged.rows.find(r=>r.task_id===null)?.minutes??0}
  })
}
