import type { PoolClient } from 'pg'
import type { VirtualAllocation } from '../teamWorkspace'
export async function virtualAllocations(db: PoolClient, projects: string[]) {
  const result = await db.query<VirtualAllocation>(`SELECT x.project_id,r.id,r.name,r.workdays,x.kind,x.rate::float8,x.capacity::float8,
    a.task_id,coalesce(a.quantity,0)::float8 AS quantity, r.capacity::float8 AS "teamCapacity",a.daily_hours AS "dailyHours"
    FROM project_resources x JOIN team_resources r ON r.id=x.resource_id LEFT JOIN virtual_assignments a
    ON a.project_id=x.project_id AND a.resource_id=x.resource_id AND EXISTS(
      SELECT 1 FROM tasks t WHERE t.id=a.task_id AND NOT t.is_deleted)
    WHERE x.project_id=ANY($1::uuid[]) ORDER BY r.name,r.id`,[projects])
  return result.rows
}
