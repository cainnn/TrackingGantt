import type { JwtPayload } from './auth'

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

// All callers alias projects as p. Creator metadata does not grant permanent access:
// administrators can revoke even the creator's membership.
// Only opt into scoped access where the caller filters *every* task-bearing result.
export function projectAccessSql(auth: JwtPayload, parameter = 1, visibility: 'full' | 'scoped' = 'full'): { sql: string; values: string[] } {
  if (auth.shareProjectId) {
    return { sql: `p.archived_at IS NULL AND p.id = $${parameter}::uuid`, values: [auth.shareProjectId] }
  }
  if (auth.teamId) {
    const scope = `p.archived_at IS NULL AND p.team_id = $${parameter}::uuid`
    if (auth.role === 'administrator') return {sql:scope, values:[auth.teamId]}
    const unrestricted = visibility === 'full' ? " AND pm.project_right IS DISTINCT FROM 'limited'" : ''
    return {sql:`${scope} AND EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id=p.id AND pm.user_id=$${parameter+1}::uuid${unrestricted})`, values:[auth.teamId,auth.userId]}
  }
  return {sql:'FALSE',values:[]}
}
