// The account grant and the selected team's grant are independent. Only the
// system administrator may select a team without an explicit membership.
export const accountScope = `
  SELECT u.id, u.username, u.email, t.id AS "teamId", t.name AS "teamName",
    CASE WHEN u.role='administrator' THEN 'owner' ELSE m.role END AS "teamRole",
    CASE WHEN u.role='administrator' THEN 'administrator'
         WHEN m.role='viewer' THEN 'view' ELSE 'admin' END AS role
  FROM users u JOIN teams t ON ($2::uuid IS NULL OR t.id=$2)
  LEFT JOIN team_members m ON m.team_id=t.id AND m.user_id=u.id
  WHERE u.id=$1 AND (u.role='administrator' OR m.user_id IS NOT NULL)`

export const reservedUsername = (name: string) =>
  ['admin', 'administrator', 'root'].includes(name.trim().toLowerCase())
