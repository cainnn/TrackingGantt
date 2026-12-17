BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-identity-management-v1'));

-- Match the case-insensitive login lookup on both new and existing databases.
-- A historical collision fails the migration without picking an account.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (lower(username));

-- A disabled account remains the author of its history. Re-enabling it
-- never revalidates tokens from a previous login.
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name varchar(80);
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE team_email_invites ADD COLUMN IF NOT EXISTS handoff_source_id uuid REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE team_email_invites ADD COLUMN IF NOT EXISTS handoff_policy text CHECK (handoff_policy IN ('keep','revoke','disable'));
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_handoff_per_project ON team_email_invites(project_id)
  WHERE handoff_source_id IS NOT NULL AND status='pending';

-- projects.user_id is the current owner's ID. Record the original author
-- just once, even if the project changes hands several times.
CREATE TABLE IF NOT EXISTS project_original_creators (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  creator_name text NOT NULL
);
CREATE TABLE IF NOT EXISTS account_migrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  team_id uuid NOT NULL,
  source_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_id uuid REFERENCES users(id) ON DELETE SET NULL,
  operation text NOT NULL CHECK(operation IN ('profile','handoff','invite','tasks','merge','disable','enable','cancel')),
  details jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_migrations_source ON account_migrations(team_id,source_id,created_at DESC);
CREATE INDEX IF NOT EXISTS account_migrations_target ON account_migrations(team_id,target_id,created_at DESC);

-- Keep the reservation and pending-member rules. A suspended user releases a
-- seat without losing their membership, calendar or old task assignments.
CREATE OR REPLACE FUNCTION team_seats(workspace uuid)
RETURNS TABLE(active integer,reserved integer,seat_limit integer) LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*)::int FROM team_members m JOIN users u ON u.id=m.user_id
          WHERE m.team_id=t.id AND NOT u.pending_activation AND u.disabled_at IS NULL),
    (SELECT count(*)::int FROM team_members m JOIN users u ON u.id=m.user_id
          WHERE m.team_id=t.id AND u.pending_activation) +
    (SELECT count(DISTINCT i.email)::int FROM team_email_invites i
          WHERE i.team_id=t.id AND i.status='pending' AND i.expires_at>now()
            AND NOT EXISTS (SELECT 1 FROM team_members m JOIN users u ON u.id=m.user_id
                            WHERE m.team_id=t.id AND lower(trim(u.email))=i.email)), t.seat_limit
  FROM teams t WHERE t.id=workspace
$$;
COMMIT;
