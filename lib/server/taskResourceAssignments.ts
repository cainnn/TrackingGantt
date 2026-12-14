import type {PoolClient} from 'pg'
import type {TaskMeta} from '../projectWorkspace'
import {id,amount,InputError} from './teamApi'

export async function withResourceNames(db:Pick<PoolClient,'query'>,project:string,meta:Record<string,TaskMeta>) {
  const rows = await db.query(`SELECT a.task_id,array_agg(r.name ORDER BY r.name,r.id) AS names,
    jsonb_agg(jsonb_build_object('name', r.name, 'hours', a.quantity, 'hoursPerDay', x.capacity,
      'workdays', r.workdays) ORDER BY r.id) FILTER (WHERE x.kind = 'labor') AS labor
    FROM virtual_assignments a JOIN team_resources r ON r.id=a.resource_id
    JOIN project_resources x ON x.project_id=a.project_id AND x.resource_id=a.resource_id
    WHERE a.project_id=$1 GROUP BY a.task_id`, [project])
  const result={...meta}
  for(const row of rows.rows) result[row.task_id]={...meta[row.task_id],virtualNames:row.names,...(row.labor && {labor:row.labor})}
  return result
}
export async function saveTaskResources(db:PoolClient,project:string,task:string,revision:unknown,values:unknown) {
  if(!Array.isArray(values)||values.length>500||!Number.isSafeInteger(revision)) throw new InputError('资源分配无效')
  const ids=values.map(v=>id(v?.id)), quantities=values.map(v=>amount(v?.quantity))
  if(new Set(ids).size!==ids.length) throw new InputError('虚拟资源重复')
  const version=await db.query('UPDATE projects SET resource_revision=resource_revision+1 WHERE id=$1 AND resource_revision=$2',[project,revision])
  if(!version.rowCount) throw new InputError('资源分配已更改，请重新加载',409)
  await db.query(`INSERT INTO project_resources(project_id,resource_id,kind,rate,capacity)
    SELECT p.id,r.id,r.kind,r.rate,r.capacity FROM projects p JOIN team_resources r ON p.team_id=r.team_id
    WHERE p.id=$1 AND r.id=ANY($2::uuid[]) ON CONFLICT DO NOTHING`,[project,ids])
  await db.query('DELETE FROM virtual_assignments WHERE project_id=$1 AND task_id=$2',[project,task])
  const added=await db.query(`INSERT INTO virtual_assignments(project_id,task_id,resource_id,quantity)
    SELECT x.project_id,$2,x.resource_id,v.qty FROM unnest($3::uuid[],$4::numeric[]) AS v(id,qty)
    JOIN project_resources x ON x.resource_id=v.id AND x.project_id=$1`,[project,task,ids,quantities])
  if(added.rowCount!==ids.length) throw new InputError('请选择当前团队中的资源',409)
}
