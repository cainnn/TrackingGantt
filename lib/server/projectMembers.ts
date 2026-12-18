import type {PoolClient} from 'pg'
import type {ProjectGrant, ProjectRight} from '../projectRights'
import type {JwtPayload} from '../auth'

import { canViewAllProjects, managesWorkspace } from '../projectAccessPolicy'
export { managesWorkspace }

export function managesProjectPeople(user:JwtPayload, project:ProjectGrant & {user_id?:string}) {
  if (user.shareProjectId || user.role==='view' || project.project_access!=='edit') return false
  return canViewAllProjects(user) || project.project_right==='admin' || (!project.project_right &&
    (managesWorkspace(user) || user.userId===project.user_id))
}

interface ProjectMember {
  calendar:import('../workloadCalendar').Availability|null
  project_right:ProjectRight|null
  pending:boolean
  firstLogin?:boolean
  activationCreator:string|null
  owner:boolean
  id:string
  username:string
  displayName:string|null
  email:string|null
  role:string
  access:'edit'|'view'
  super:boolean
  projectManager:boolean
}

// Project administration and participation are independent. Even a system
// administrator appears on the roster only with an explicit project membership.
export async function projectMembers(db:Pick<PoolClient,'query'>,project:string,includeEmail=false) {
  const result=await db.query<ProjectMember>(`SELECT u.id,u.username,u.display_name AS "displayName",CASE WHEN $2 THEN u.email END AS email,
    u.pending_activation AS pending,CASE WHEN $2 THEN u.pending_created_by END AS "activationCreator",
    CASE WHEN $2 THEN (u.must_change_password OR u.assigned_initial_password) END AS "firstLogin",
    CASE WHEN tm.role='owner' THEN NULL ELSE pm.project_right END AS project_right,tm.workload_calendar AS calendar,u.id=p.user_id AS owner,
    coalesce(tm.role,'platform') AS role,u.role='administrator' AS super,
    EXISTS (SELECT 1 FROM project_status_managers sm WHERE sm.project_id=pm.project_id AND sm.user_id=pm.user_id) AS "projectManager",
    CASE WHEN tm.role='owner' THEN 'edit' WHEN tm.role='viewer' THEN 'view' ELSE pm.access_mode END AS access
    FROM project_memberships pm JOIN projects p ON p.id=pm.project_id JOIN users u ON u.id=pm.user_id
    LEFT JOIN team_members tm ON tm.team_id=p.team_id AND tm.user_id=pm.user_id
    WHERE p.id=$1 AND u.disabled_at IS NULL AND (tm.user_id IS NOT NULL OR u.role='administrator') ORDER BY u.username,u.id`,[project,includeEmail])
  return result.rows
}
