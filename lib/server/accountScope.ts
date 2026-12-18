import {subscriptionSummary, type License} from '../subscription'

// The account grant and the selected team's grant are independent. Only the
// system administrator may select a team for platform operations without joining it.
// This does not confer the owner's access to that team's projects.
export const accountScope = `
  SELECT u.id, u.username, coalesce(u.email,'') AS email, u.display_name AS "displayName", u.session_version AS "sessionVersion",
    t.id AS "teamId", t.name AS "teamName", u.view_project_id AS "viewProjectId",
    s.plan, s.ends_at, s.auto_renew, statement_timestamp() AS now,
    CASE WHEN u.view_project_id IS NOT NULL THEN 'project_viewer' ELSE COALESCE(m.role,'platform') END AS "teamRole",
    CASE WHEN u.view_project_id IS NOT NULL THEN 'view'
         WHEN u.role='administrator' THEN 'administrator'
         WHEN m.role='viewer' THEN 'view' ELSE 'admin' END AS role
  FROM users u JOIN teams t ON ($2::uuid IS NULL OR t.id=$2)
  JOIN team_subscriptions s ON s.team_id=t.id
  LEFT JOIN team_members m ON m.team_id=t.id AND m.user_id=u.id
  WHERE u.id=$1 AND NOT u.pending_activation AND NOT u.must_change_password
    AND u.disabled_at IS NULL AND (
      (u.view_project_id IS NULL AND (u.role='administrator' OR m.user_id IS NOT NULL))
      OR (u.view_project_id IS NOT NULL AND u.role='view' AND EXISTS (
        SELECT 1 FROM projects vp WHERE vp.id=u.view_project_id AND vp.team_id=t.id AND vp.archived_at IS NULL)))`

export function accountDetails<T extends {plan:License;ends_at:Date|null;auto_renew:boolean;now:Date}>(row:T) {
  const {plan,ends_at,auto_renew,now,...user}=row
  return {...user,subscription:subscriptionSummary(plan,ends_at,auto_renew,now)}
}

export const reservedUsername = (name: string) =>
  ['admin', 'administrator', 'root'].includes(name.trim().toLowerCase())
