import pool from './db'
import type { JwtPayload } from './auth'
import { isUuid, projectAccessSql } from './projectAccessPolicy'

export async function getAccessibleProject(projectId: string, auth: JwtPayload) {
  if (!isUuid(projectId)) return { rows: [], rowCount: 0 }
  const access = projectAccessSql(auth, 2)
  return pool.query(`SELECT p.*,CASE WHEN $${access.values.length+2} THEN 'edit' ELSE COALESCE((SELECT m.access_mode FROM project_memberships m WHERE m.project_id=p.id AND m.user_id=$${access.values.length+3}::uuid),'view') END AS project_access FROM projects p WHERE p.id = $1 AND (${access.sql})`, [projectId, ...access.values, auth.role === 'administrator' || !!auth.shareProjectId,auth.userId])
}

export async function hasProjectAccess(projectId: string, auth: JwtPayload): Promise<boolean> {
  return (await getAccessibleProject(projectId, auth)).rows.length > 0
}
