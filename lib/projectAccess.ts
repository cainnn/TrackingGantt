import pool from './db'
import type { JwtPayload } from './auth'
import { isUuid, projectAccessSql } from './projectAccessPolicy'

/** Select the same per-project grant for directory cards and individual projects. */
export function projectAccessModeSql(auth: JwtPayload, parameter: number) {
  return {
    sql: `CASE WHEN $${parameter} THEN NULL ELSE (SELECT m.project_right FROM project_memberships m WHERE m.project_id=p.id AND m.user_id=$${parameter + 1}::uuid) END AS project_right,
      CASE WHEN $${parameter} THEN 'edit' ELSE COALESCE((SELECT m.access_mode FROM project_memberships m WHERE m.project_id=p.id AND m.user_id=$${parameter + 1}::uuid),'view') END AS project_access,
      EXISTS (SELECT 1 FROM project_status_managers sm WHERE sm.project_id = p.id AND sm.user_id = $${parameter + 1}::uuid) AS is_project_manager`,
    values: [auth.role === 'administrator' || !!auth.shareProjectId, auth.userId],
  }
}

export async function getAccessibleProject(projectId: string, auth: JwtPayload, visibility: 'full'|'scoped' = 'full') {
  if (!isUuid(projectId)) return { rows: [], rowCount: 0 }
  const access = projectAccessSql(auth, 2, visibility)
  const mode = projectAccessModeSql(auth, access.values.length + 2)
  return pool.query(`SELECT p.*, ${mode.sql} FROM projects p WHERE p.id = $1 AND (${access.sql})`, [projectId, ...access.values, ...mode.values])
}

export async function hasProjectAccess(projectId: string, auth: JwtPayload, visibility: 'full'|'scoped' = 'full'): Promise<boolean> {
  return (await getAccessibleProject(projectId, auth, visibility)).rows.length > 0
}
