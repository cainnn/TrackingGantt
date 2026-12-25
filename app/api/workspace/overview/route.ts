import { annotateAssignmentStatus } from '@/lib/server/assignmentStatus'
import { allowed, omitBudget, requireBenefit } from '@/lib/server/benefits'
import type { NextRequest } from 'next/server'
import { teamApi, InputError, id } from '@/lib/server/teamApi'
import { virtualAllocations } from '@/lib/server/virtualAllocations'
import { projectAccessModeSql } from '@/lib/projectAccess'
import { attachLoadData } from '@/lib/server/loadProjects'
import { visibleMeta } from '@/lib/server/scopedProject'
import { canCreatePersonalTask, canSeeBudget, explicitlyAssigned } from '@/lib/projectRights'
import { projectAccessSql } from '@/lib/projectAccessPolicy'

export function GET(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const params=req.nextUrl.searchParams, mode=params.get('view'), project=params.get('project')
    if (!['mine','load','reports','choices'].includes(mode||'')) throw new InputError('视图无效')
    if(mode==='load')requireBenefit(user,'workload')
    if(mode==='reports')requireBenefit(user,'reports')
    const access=projectAccessSql(user,3,'scoped')
    const grant=projectAccessModeSql(user,access.values.length+3)
    const projects=(await db.query(`SELECT p.id,p.name,p.status_date,p.time_granularity,p.progress_mode,p.project_settings,p.health_status,w.task_meta,w.resources,${grant.sql},
      EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id=p.id AND pm.user_id=$2::uuid) AS can_create_personal_task
      FROM projects p LEFT JOIN project_workspace w ON w.project_id=p.id
      WHERE ($1::uuid IS NULL OR p.id=$1) AND (${access.sql}) ORDER BY p.name`,[project?id(project):null,user.userId,...access.values,...grant.values])).rows
    const ids=projects.map(p=>p.id)
    const limited=projects.filter(p=>p.project_right==='limited').map(p=>p.id)
    const legacy=projects.filter(p=>!p.project_right).map(p=>p.id)
    const costProjects=projects.filter(p=>canSeeBudget(p.project_right)).map(p=>p.id)
    for(const p of projects){
      p.can_create_personal_task &&= user.role!=='view' && canCreatePersonalTask(p)
      p.task_meta=visibleMeta(p.task_meta??{},p)
      if(!allowed(user,'budget'))omitBudget(p.task_meta)
    }
    const tasks=(await db.query(`SELECT t.id,t.project_id,t.name,t.task_code,t.assignee,t.start_date,t.end_date,t.duration,t.percent_done,t.is_milestone,t.inactive
      FROM tasks t LEFT JOIN project_workspace w ON w.project_id=t.project_id WHERE t.project_id=ANY($1::uuid[]) AND NOT t.is_deleted
      AND ($2::text IS NULL OR CASE WHEN (w.task_meta->t.id::text) ? 'people'
        THEN (w.task_meta->t.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$3::text))
        ELSE t.project_id=ANY($4::uuid[]) AND lower(trim(t.assignee))=lower($2) END)
      AND NOT EXISTS(SELECT 1 FROM tasks c WHERE c.parent_id=t.id AND NOT c.is_deleted)
      ORDER BY t.project_id,t.order_index,t.id`,[ids,mode==='mine'?user.username:null,user.userId,legacy])).rows
    const allocations=mode==='load'?await attachLoadData(db,user,projects):
      mode==='reports'?await virtualAllocations(db,costProjects):[]
    const visibleTasks=tasks.map(t=>t.id)
    const visibleIds=new Set<string>(visibleTasks)
    if(mode==='mine')for(const p of projects) {
      for(const taskId of Object.keys(p.task_meta))if(!visibleIds.has(taskId))delete p.task_meta[taskId]
    }
    if (mode!=='load') await annotateAssignmentStatus(db,projects,visibleIds,mode==='reports'?undefined:tasks)
    // Full plan visibility does not expand a limited member's personal time log.
    const assignedLogs=mode==='reports'?projects.flatMap(p=>p.project_right==='limited'?
      Object.keys(p.task_meta).filter(key=>visibleIds.has(key)&&explicitlyAssigned(p.task_meta[key],user.userId)):[]):[]
    const time=mode==='reports'?(await db.query(`SELECT project_id,sum(minutes)::int AS minutes FROM workspace_entries
      WHERE kind='time' AND project_id=ANY($1::uuid[])
      AND (NOT(project_id=ANY($2::uuid[])) OR (user_id=$3 AND task_id=ANY($4::uuid[])))
      GROUP BY project_id`,[ids,limited,user.userId,assignedLogs])).rows:[]
    const logs=mode==='reports'?(await db.query(`SELECT e.project_id,t.name AS task_name,u.username,e.entry_date,e.minutes,e.note
      FROM workspace_entries e LEFT JOIN tasks t ON t.id=e.task_id LEFT JOIN users u ON u.id=e.user_id
      WHERE e.kind='time' AND e.project_id=ANY($1::uuid[]) AND (e.project_id=ANY($2::uuid[]) OR e.user_id=$3)
      AND (NOT(e.project_id=ANY($4::uuid[])) OR e.task_id=ANY($5::uuid[]))
      ORDER BY e.entry_date DESC,e.created_at DESC,e.id`,[ids,user.role==='administrator'?costProjects:[],user.userId,limited,assignedLogs])).rows:[]
    const notices=mode==='mine'?(await db.query(`SELECT n.project_id,n.task_id,t.name,p.name AS project_name,n.assigned_at
      FROM task_assignment_notices n JOIN projects p ON p.id=n.project_id JOIN tasks t ON t.id=n.task_id AND t.project_id=p.id
      WHERE n.project_id=ANY($1::uuid[]) AND n.user_id=$2 AND n.read_at IS NULL AND NOT t.is_deleted AND n.task_id=ANY($3::uuid[])
      ORDER BY n.assigned_at DESC,t.name LIMIT 100`,[ids,user.userId,visibleTasks])).rows:[]
    return {projects,tasks,allocations,time,logs,notices}
  })
}
