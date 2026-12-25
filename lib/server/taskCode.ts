import type { PoolClient } from 'pg'

/** Called under the plan lock. Never reuse a code from a deleted task. */
export async function nextTaskCode(client: PoolClient, projectId: string): Promise<string> {
  const res = await client.query(
    `SELECT COALESCE(MAX(
       CASE WHEN task_code ~ '^\\d+$' THEN CAST(task_code AS NUMERIC)
            WHEN task_code ~ '^T-\\d+$' THEN CAST(SUBSTRING(task_code FROM 3) AS NUMERIC)
            ELSE 0 END
     ), 0) + 1 AS seq
     FROM tasks WHERE project_id = $1 AND task_code IS NOT NULL`,
    [projectId]
  )
  return String(res.rows[0].seq)
}
