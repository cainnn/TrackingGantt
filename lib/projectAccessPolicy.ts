import type { JwtPayload } from './auth'

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

type WorkspaceIdentity = { role: string; teamRole?: string; shareProjectId?: string;viewProjectId?:string|null }

/** Team roles are resolved from the current workspace on every request. */
export function canViewAllProjects(user: WorkspaceIdentity) {
  return !user.viewProjectId && !user.shareProjectId && user.role !== 'view' && user.teamRole === 'owner'
}

export function managesWorkspace(user: WorkspaceIdentity) {
  return !user.viewProjectId && !user.shareProjectId && user.role !== 'view' &&
    (user.role === 'administrator' || user.teamRole === 'owner' || user.teamRole === 'manager')
}

// All callers alias projects as p. A creator receives an explicit membership
// on creation. A revoked membership cannot be replaced by a name or assignment.
// Use scoped only when every task-bearing result also filters limited members.
// Manage matches managesProjectPeople, including the legacy edit grant.
export function projectAccessSql(
  auth: JwtPayload, parameter = 1, visibility: 'full' | 'scoped' | 'manage' = 'full',
  lifecycle: 'active' | 'archived' = 'active',
): { sql: string; values: string[] } {
  const denied = {sql:'FALSE',values:[]}
  if(auth.viewProjectId){
    if(!auth.teamId||auth.role!=='view'||auth.shareProjectId||visibility==='manage'||lifecycle!=='active')return denied
    return {sql:`p.archived_at IS NULL AND p.team_id=$${parameter}::uuid AND p.id=$${parameter+1}::uuid
      AND EXISTS (SELECT 1 FROM users pv WHERE pv.id=$${parameter+2}::uuid AND pv.view_project_id=p.id
        AND pv.disabled_at IS NULL AND pv.role='view')`,values:[auth.teamId,auth.viewProjectId,auth.userId]}
  }
  if (auth.shareProjectId) {
    if (visibility === 'manage' || lifecycle === 'archived') return denied
    return { sql: `p.archived_at IS NULL AND p.id = $${parameter}::uuid`, values: [auth.shareProjectId] }
  }
  if (!auth.teamId || (visibility === 'manage' && auth.role === 'view')) return denied
  const scope = `p.archived_at IS ${lifecycle === 'archived' ? 'NOT ' : ''}NULL AND p.team_id = $${parameter}::uuid`
  if (canViewAllProjects(auth)) return {sql:scope, values:[auth.teamId]}
  const member = `$${parameter+1}::uuid`
  const grant = visibility === 'manage'
    ? ` AND pm.access_mode='edit' AND (pm.project_right='admin' OR (pm.project_right IS NULL${managesWorkspace(auth) ? '' : ' AND p.user_id='+member}))`
    : visibility === 'full' ? " AND pm.project_right IS DISTINCT FROM 'limited'" : ''
  return {sql:`${scope} AND EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id=p.id AND pm.user_id=${member}${grant})`, values:[auth.teamId,auth.userId]}
}
