import { allowed, requireBenefit } from '@/lib/server/benefits'
import type { NextRequest } from 'next/server'
import { teamApi, InputError, body, label, amount, id, projectScope } from '@/lib/server/teamApi'
import { managesProjectPeople } from '@/lib/server/projectMembers'
import { canSeeBudget } from '@/lib/projectRights'
import { RESOURCE_KINDS } from '@/lib/teamWorkspace'

export function GET(req: NextRequest) {
  return teamApi(req, async (db,user) => {
    const project = id(req.nextUrl.searchParams.get('project'))
    const grant=await projectScope(db,user,project)
    const catalog = await db.query(`SELECT r.id,r.name,r.workdays,r.kind,r.rate::float8,r.capacity::float8 FROM team_resources r
      WHERE r.team_id=$2 AND NOT EXISTS(SELECT 1 FROM project_resources x WHERE x.resource_id=r.id AND x.project_id=$1)
      ORDER BY r.name,r.id`,[project,user.teamId])
    const resources = await db.query(`SELECT r.id,r.name,r.workdays,x.kind,x.rate::float8,x.capacity::float8 FROM project_resources x
      JOIN team_resources r ON r.id=x.resource_id WHERE x.project_id=$1 ORDER BY r.name`,[project])
    const assignments = await db.query(`SELECT a.resource_id,a.task_id,a.quantity::float8,a.daily_hours AS "dailyHours" FROM virtual_assignments a
      JOIN tasks t ON t.id=a.task_id AND NOT t.is_deleted WHERE a.project_id=$1`,[project])
    const {rows:[{resource_revision:revision}]} = await db.query('SELECT resource_revision FROM projects WHERE id=$1',[project])
    const canManage = canSeeBudget(grant.project_right) && grant.project_access==='edit' && user.role!=='view'
    const showCost = canSeeBudget(grant.project_right) && allowed(user,'budget')
    const safe=(rows:typeof resources.rows)=>showCost?rows:rows.filter(r=>r.kind!=='fixed').map(r=>({...r,rate:0}))
    const shown=safe(resources.rows)
    const visible=new Set(shown.map(r=>r.id))
    return {revision,showCost,canConvert:allowed(user,'conversion') && managesProjectPeople(user,grant),resources:shown,catalog:canManage?safe(catalog.rows):[],assignments:assignments.rows.filter(a=>visible.has(a.resource_id)),canManage}
  })
}

export function POST(req: NextRequest) {
  return teamApi(req,async (db,user) => {
    const data=await body(req), project=id(data.project)
    const grant=await projectScope(db,user,project,true)
    if(!canSeeBudget(grant.project_right))throw new InputError('只有项目管理员能修改资源与成本',403)
    const version = await db.query('UPDATE projects SET resource_revision=resource_revision+1 WHERE id=$1 AND resource_revision=$2 RETURNING resource_revision',[project,Number.isSafeInteger(data.revision)?data.revision:-1])
    if (!version.rowCount) throw new InputError('资源已更新，请刷新后重试',409)
    if(!allowed(user,'budget')) {
      const targets=data.action==='remove'&&Array.isArray(data.ids)?data.ids.map(id):data.resource?[id(data.resource)]:[]
      if(targets.length && (await db.query(`SELECT 1 FROM project_resources
        WHERE project_id=$1 AND resource_id=ANY($2::uuid[]) AND kind='fixed'`,[project,targets])).rowCount)requireBenefit(user,'budget')
      if(data.action==='link'&&(await db.query("SELECT 1 FROM team_resources WHERE team_id=$1 AND id=$2 AND kind='fixed'",[user.teamId,id(data.resource)])).rowCount)requireBenefit(user,'budget')
    }
    if (data.action==='remove') {
      if (!Array.isArray(data.ids) || !data.ids.length) throw new InputError('请选择资源')
      await db.query('DELETE FROM project_resources WHERE project_id=$1 AND resource_id=ANY($2::uuid[])',[project,data.ids.map(id)])
      return true
    }
    if (['create','link','edit'].includes(data.action)) {
      const kind=data.kind, rate=amount(data.rate), capacity=amount(data.capacity,24)
      if(kind==='fixed' || rate>0)requireBenefit(user,'budget')
      if (typeof kind!=='string' || !Object.hasOwn(RESOURCE_KINDS,kind)) throw new InputError('无效资源类型')
      let resourceId: string
      if (data.action==='create') {
        const result=await db.query('INSERT INTO team_resources(creator_id,name,kind,rate,capacity,team_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[user.userId,label(data.name,100),kind,rate,capacity,user.teamId])
        resourceId=result.rows[0].id
      } else {
        resourceId=id(data.resource)
        if (data.action==='link') {
          const found=await db.query('SELECT id FROM team_resources WHERE id=$1 AND team_id=$2',[resourceId,user.teamId])
          if (!found.rowCount) throw new InputError('团队资源不存在',404)
        }
      }
      if(!allowed(user,'budget') && data.action==='edit' && (await db.query("SELECT 1 FROM project_resources WHERE project_id=$1 AND resource_id=$2 AND (rate>0 OR kind='fixed')",[project,resourceId])).rowCount)requireBenefit(user,'budget')
      if (data.action==='edit') {
        const changed=await db.query('UPDATE project_resources SET rate=$3,capacity=$4 WHERE project_id=$1 AND resource_id=$2 AND kind=$5',[project,resourceId,rate,capacity,kind])
        if (!changed.rowCount) throw new InputError('资源不存在或类型已改变',409)
      } else {
        const added=await db.query(`INSERT INTO project_resources(project_id,resource_id,kind,rate,capacity)
          SELECT $1,$2,$3,$4,$5 WHERE NOT EXISTS(SELECT 1 FROM project_resources x JOIN team_resources r ON r.id=x.resource_id
            WHERE x.project_id=$1 AND lower(r.name)=(SELECT lower(name) FROM team_resources WHERE id=$2))
          ON CONFLICT DO NOTHING`,[project,resourceId,kind,rate,capacity])
        if (!added.rowCount) throw new InputError('项目已有同名资源',409)
      }
      return {id:resourceId}
    }
    const resource=id(data.resource), task=id(data.task)
    if (data.action==='unassign') {
      await db.query('DELETE FROM virtual_assignments WHERE project_id=$1 AND resource_id=$2 AND task_id=$3',[project,resource,task])
    } else if (data.action==='assign') {
      if(!allowed(user,'workload')&&(await db.query(`SELECT 1 FROM virtual_assignments WHERE project_id=$1
        AND resource_id=$2 AND task_id=$3 AND daily_hours IS NOT NULL AND quantity<>$4`,
        [project,resource,task,amount(data.quantity)])).rowCount)requireBenefit(user,'workload')
      const added=await db.query(`INSERT INTO virtual_assignments(project_id,resource_id,task_id,quantity)
        SELECT x.project_id,x.resource_id,t.id,$4 FROM project_resources x JOIN tasks t ON t.project_id=x.project_id
        WHERE x.project_id=$1 AND x.resource_id=$2 AND t.id=$3 AND NOT t.is_deleted AND NOT EXISTS(
          SELECT 1 FROM tasks c WHERE c.parent_id=t.id AND NOT c.is_deleted)
        ON CONFLICT(project_id,resource_id,task_id) DO UPDATE SET quantity=excluded.quantity,
          daily_hours=CASE WHEN virtual_assignments.quantity=excluded.quantity THEN virtual_assignments.daily_hours END`,[project,resource,task,amount(data.quantity)])
      if (!added.rowCount) throw new InputError('请先保存任务，并选择本项目的叶子任务及资源',409)
    } else throw new InputError('未知操作')
    return true
  })
}
