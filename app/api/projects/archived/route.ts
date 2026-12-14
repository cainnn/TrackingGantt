import type { NextRequest } from 'next/server'
import { projectAdminApi } from '@/lib/server/projectManagement'

export function GET(req: NextRequest) {
  return projectAdminApi(req, async (db, user) => {
    const result = await db.query(`SELECT p.id, p.name, p.archived_at,
      (SELECT count(*)::int FROM tasks t WHERE t.project_id=p.id AND NOT t.is_deleted) AS task_count
      FROM projects p WHERE p.team_id=$1 AND p.archived_at IS NOT NULL
      ORDER BY p.archived_at DESC, p.id`, [user.teamId])
    return result.rows
  })
}
