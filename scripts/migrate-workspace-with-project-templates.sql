-- Run after migrate-workspace-tenants.sql. Archiving retains project IDs and all grants.
BEGIN;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_at timestamptz(3);
CREATE INDEX IF NOT EXISTS projects_team_archived_idx ON projects(team_id, archived_at DESC)
  WHERE archived_at IS NOT NULL;

-- A template is an independent plan, not a reference to the source project.
CREATE TABLE IF NOT EXISTS project_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
  description varchar(500) NOT NULL DEFAULT '',
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot->'tasks') = 'array'),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS project_templates_team_name_idx ON project_templates(team_id, lower(name));
COMMIT;
