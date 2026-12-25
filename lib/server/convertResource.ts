import type { PoolClient } from 'pg'
import type { Task } from '../../types'
import type { TaskMeta, Resource } from '../projectWorkspace'
import {automaticSplit} from '../resourceWorkload'
import {mergeDailyHours, validateDailyHours, type DailyHours} from '../workloadCalendar'
import { resourceBudget } from '../projectBudget'
import { InputError } from './teamApi'

export async function conversionSource(db:PoolClient, project:string, resource:string) {
  const row=(await db.query(`SELECT x.project_id,x.resource_id AS id,x.kind,x.rate::float8,x.capacity::float8,r.name,r.workdays,
    p.resource_revision,p.project_settings FROM project_resources x JOIN projects p ON p.id=x.project_id
    JOIN team_resources r ON r.id=x.resource_id AND r.team_id=p.team_id
    WHERE x.project_id=$1 AND x.resource_id=$2 FOR UPDATE OF x`,[project,resource])).rows[0]
  if (!row) throw new InputError('此资源已不在该项目中，请刷新人员列表',409)
  if (row.kind!=='labor') throw new InputError('只有人工类虚拟资源可以转换为成员')
  return row
}

// Caller holds the team and project locks. The roster, assignments and notices
// move together or roll back together. No other project or team resource changes.
export async function convertResource(db:PoolClient, project:string, resource:string, userId:string) {
  const source=await conversionSource(db,project,resource)
  const member=(await db.query(`SELECT u.username,tm.workload_calendar AS calendar
    FROM users u JOIN project_memberships m ON m.user_id=u.id
    JOIN projects p ON p.id=m.project_id
    LEFT JOIN team_members tm ON tm.user_id=m.user_id AND tm.team_id=p.team_id
    WHERE m.project_id=$1 AND m.user_id=$2`,[project,userId])).rows[0]
  if (!member) throw new InputError('受让人必须是该项目的真实成员',409)
  await db.query('INSERT INTO project_workspace(project_id) VALUES($1) ON CONFLICT DO NOTHING',[project])
  const current=(await db.query<{task_meta:Record<string,TaskMeta>;resources:Resource[]}>(
    'SELECT task_meta,resources FROM project_workspace WHERE project_id=$1 FOR UPDATE',[project])).rows[0]
  const assigned=await db.query<Task & {quantity:number;summary:boolean;daily_hours:DailyHours|null}>(`SELECT t.*,a.quantity::float8,a.daily_hours,
    EXISTS(SELECT 1 FROM tasks c WHERE c.project_id=t.project_id AND c.parent_id=t.id AND NOT c.is_deleted) AS summary
    FROM virtual_assignments a JOIN tasks t ON a.task_id=t.id AND t.project_id=a.project_id
    WHERE a.project_id=$1 AND a.resource_id=$2 AND NOT t.is_deleted FOR UPDATE OF t`,[project,resource])
  for (const task of assigned.rows) {
    if (task.summary) throw new InputError('请先将汇总任务的资源分配移到子任务',409)
    const {quantity,cents}=resourceBudget(source,task.quantity,task,source.project_settings)
    const entry=current.task_meta[task.id]??{}
    const people=entry.people??[]
    const prior=people.find(m=>m.userId===userId)
    const hours=Math.round(((prior?.hours??0)+quantity)*100)/100
    const convertedCostCents=(prior?.convertedCostCents??0)+cents
    if(hours>100000 || !Number.isSafeInteger(convertedCostCents) || (!prior && people.length>=500)) {
      throw new InputError('合并后的工时、金额或人数超出限制，请先调整资源分配',409)
    }
    let dailyHours
    if((task.daily_hours||prior?.dailyHours)&&source.project_settings?.workloadMode!=='duration'){
      const labor={name:source.name,hoursPerDay:source.capacity,workdays:source.workdays}
      const person=current.resources.find(r=>r.name===member.username)??{name:member.username,hoursPerDay:8,...member.calendar}
      const incoming=task.daily_hours??automaticSplit(task,labor,quantity,source.project_settings)
      const existing=prior?.dailyHours??automaticSplit(task,person,prior?.hours??0,source.project_settings)
      try{
        dailyHours=validateDailyHours(mergeDailyHours(existing,incoming),hours,task)
      }catch(e){throw new InputError('请先核对转交任务的逐日工时。'+(e as Error).message,409)}
    }
    const transfer={userId,username:member.username,hours,convertedCostCents,...(dailyHours&&{dailyHours})}
    current.task_meta[task.id]={...entry,people:prior?people.map(p=>p.userId===userId?transfer:p):[...people,transfer]}
    delete current.task_meta[task.id].pendingAssignee
  }
  if(!current.resources.some(r=>r.name===member.username)){
    if(current.resources.length>=500) throw new InputError('项目人员容量表已满，请先调整',409)
    current.resources.push({name:member.username,hoursPerDay:source.capacity,workdays:source.workdays})
  }
  await db.query('UPDATE project_workspace SET revision=revision+1, task_meta=$2::jsonb, resources=$3::jsonb, updated_at=now() WHERE project_id=$1',
    [project,JSON.stringify(current.task_meta),JSON.stringify(current.resources)])
  await db.query('DELETE FROM project_resources WHERE project_id=$1 AND resource_id=$2',[project,resource])
  await db.query('UPDATE projects SET resource_revision=resource_revision+1 WHERE id=$1',[project])
  return {transferred:assigned.rows.map(t=>t.id),username:member.username}
}
