import type { PoolClient } from 'pg'
import type { Dependency, Task } from '../../types'
import { retainSuccessorDates } from '../statusCalibration'

/** The caller holds the plan lock. Write the accepted schedule alongside
 * the date edit, without touching a successor task or its dependency rules. */
export async function persistCalibration(db: PoolClient, project: string, before: Task[], updates: Task[],
  links: Dependency[], sources?: ReadonlySet<string>) {
  const next = retainSuccessorDates(before, updates, links, sources)
  const changed = next.filter((d, i) => d.retained_schedule !== links[i].retained_schedule)
    .map(({ id, retained_schedule }) => ({ id, retained_schedule }))
  if (!changed.length) return
  await db.query(`UPDATE dependencies d SET retained_schedule=x.retained_schedule
    FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, retained_schedule text)
    WHERE d.project_id=$1 AND d.id=x.id`, [project, JSON.stringify(changed)])
}
