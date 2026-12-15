import type {PoolClient} from 'pg'
import type {TaskMeta} from '../projectWorkspace'
import type {Task} from '../../types'
import {validateDailyHours} from '../workloadCalendar'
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
export function dailySplit(raw:unknown,hours:number,task:Task,automatic:boolean) {
  if(raw==null)return undefined
  if(automatic)throw new InputError('固定持续时间模式会自动计算工时，无法手动分配到日期')
  try{return validateDailyHours(raw,hours,task)}catch(error){throw new InputError((error as Error).message)}
}

export async function saveTaskResources(db:PoolClient,project:string,task:Task,revision:unknown,values:unknown,automatic:boolean,canSplit:boolean) {
  if(!Array.isArray(values)||values.length>500||!Number.isSafeInteger(revision)) throw new InputError('资源分配无效')
  const ids=values.map(v=>id(v?.id))
  const assignments=values.map((v,i)=>{
    const qty=amount(v.quantity)
    return {id:ids[i],qty,days:dailySplit(v.dailyHours,qty,task,automatic)}
  })
  if(new Set(ids).size!==ids.length) throw new InputError('虚拟资源重复')
  const version=await db.query('UPDATE projects SET resource_revision=resource_revision+1 WHERE id=$1 AND resource_revision=$2',[project,revision])
  if(!version.rowCount) throw new InputError('资源分配已更改，请重新加载',409)
  await db.query(`INSERT INTO project_resources(project_id,resource_id,kind,rate,capacity)
    SELECT p.id,r.id,r.kind,r.rate,r.capacity FROM projects p JOIN team_resources r ON p.team_id=r.team_id
    WHERE p.id=$1 AND r.id=ANY($2::uuid[]) ON CONFLICT DO NOTHING`,[project,ids])
  // A lower tier cannot see fixed costs. Never treat their omission as a deletion.
  await db.query(`DELETE FROM virtual_assignments a USING project_resources x
    WHERE a.project_id=$1 AND a.task_id=$2 AND NOT (a.resource_id=ANY($3::uuid[]))
      AND x.project_id=a.project_id AND x.resource_id=a.resource_id AND ($4 OR x.kind<>'fixed')`,
    [project,task.id,ids,canSplit])
  const added=await db.query(`INSERT INTO virtual_assignments(project_id,task_id,resource_id,quantity,daily_hours)
    SELECT x.project_id,$2,x.resource_id,v.qty,v.days
    FROM jsonb_to_recordset($3::jsonb) AS v(id uuid,qty numeric,days jsonb)
    JOIN project_resources x ON x.resource_id=v.id AND x.project_id=$1
    WHERE (v.days IS NULL OR x.kind='labor') AND ($5 OR x.kind<>'fixed')
    ON CONFLICT(project_id,resource_id,task_id) DO UPDATE SET
      quantity=excluded.quantity,
      daily_hours=CASE WHEN $4 AND virtual_assignments.quantity=excluded.quantity
        THEN virtual_assignments.daily_hours ELSE excluded.daily_hours END
      WHERE $5 OR virtual_assignments.daily_hours IS NULL OR virtual_assignments.quantity=excluded.quantity`,
      [project,task.id,JSON.stringify(assignments),automatic||!canSplit,canSplit])
  if(added.rowCount!==ids.length) throw new InputError('请选择本项目可用的资源，只有人工资源可按天分配',409)
}
