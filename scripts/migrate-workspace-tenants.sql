BEGIN;
SELECT pg_advisory_xact_lock(hashtext('workspace-tenants-v1'));
CREATE TABLE IF NOT EXISTS teams (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 legacy boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS teams_legacy_idx ON teams(legacy) WHERE legacy;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_team_id uuid REFERENCES teams ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS team_members (
 team_id uuid NOT NULL REFERENCES teams ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 role text NOT NULL CHECK(role IN ('owner','manager','member','viewer')), joined_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(team_id,user_id)
);
CREATE INDEX IF NOT EXISTS team_members_user_idx ON team_members(user_id);
CREATE TABLE IF NOT EXISTS team_invites (
 digest text PRIMARY KEY,team_id uuid NOT NULL REFERENCES teams ON DELETE CASCADE,
 role text NOT NULL CHECK(role IN ('member','viewer')), expires_at timestamptz NOT NULL
);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES teams;
ALTER TABLE portfolios ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES teams;
ALTER TABLE team_resources ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES teams;
DO $$
DECLARE old_team uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM app_migrations WHERE name='workspace-tenants-v1') THEN
  INSERT INTO teams(name,legacy) VALUES('My Team',true) RETURNING id INTO old_team;
  INSERT INTO team_members(team_id,user_id,role) SELECT old_team,id,
    CASE WHEN role='administrator' THEN 'owner' WHEN role='view' THEN 'viewer' ELSE 'member' END FROM users;
  UPDATE projects SET team_id=old_team WHERE team_id IS NULL;
  UPDATE portfolios SET team_id=old_team WHERE team_id IS NULL;
  UPDATE team_resources SET team_id=old_team WHERE team_id IS NULL;
  INSERT INTO app_migrations(name) VALUES('workspace-tenants-v1');
 END IF;
END $$;
ALTER TABLE projects ALTER COLUMN team_id SET NOT NULL;
ALTER TABLE portfolios ALTER COLUMN team_id SET NOT NULL;
ALTER TABLE team_resources ALTER COLUMN team_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS projects_team_idx ON projects(team_id);
CREATE INDEX IF NOT EXISTS portfolios_team_user_idx ON portfolios(team_id,user_id);
COMMIT;
