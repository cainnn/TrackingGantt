import type { NextRequest } from 'next/server'
import { projectAccessSql } from '@/lib/projectAccessPolicy'
import { projectAdminApi } from '@/lib/server/projectManagement'

export function GET(req: NextRequest) {
  return projectAdminApi(req, async (db, user) => {
    const access = projectAccessSql(user, 1, 'manage', 'archived')
    const result = await db.query(`SELECT p.id, p.name, p.archived_at,
      (SELECT count(*)::int FROM tasks t WHERE t.project_id=p.id AND NOT t.is_deleted) AS task_count
      FROM projects p WHERE ${access.sql}
      ORDER BY p.archived_at DESC, p.id`, access.values)
    return result.rows
  })
}
