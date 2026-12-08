BEGIN;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS resource_revision integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS team_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK(kind IN ('labor','material','fixed')),
  rate numeric(14,2) NOT NULL,
  capacity numeric(5,2) NOT NULL,
  creator_id uuid REFERENCES users(id) ON DELETE SET NULL,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100)
);
CREATE TABLE IF NOT EXISTS project_resources (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL REFERENCES team_resources(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('labor','material','fixed')),
  rate numeric(14,2) NOT NULL CHECK(rate>=0),
  capacity numeric(5,2) NOT NULL CHECK(capacity BETWEEN 0 AND 24),
  PRIMARY KEY(project_id,resource_id)
);
CREATE TABLE IF NOT EXISTS virtual_assignments (
  project_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  quantity numeric(14,2) NOT NULL CHECK(quantity>=0),
  PRIMARY KEY(project_id,resource_id,task_id),
  FOREIGN KEY(project_id,resource_id) REFERENCES project_resources ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS workspace_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK(kind IN ('time','message','file')),
  note text NOT NULL DEFAULT '',
  entry_date date NOT NULL DEFAULT CURRENT_DATE,
  minutes integer,
  file_name text,
  content bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind='time' AND minutes IS NOT NULL AND minutes BETWEEN 1 AND 1440) OR (kind<>'time' AND minutes IS NULL)),
  CHECK ((kind='file' AND content IS NOT NULL AND octet_length(content)<=5242880 AND file_name IS NOT NULL) OR (kind<>'file' AND content IS NULL))
);
CREATE INDEX IF NOT EXISTS workspace_entries_project_kind ON workspace_entries(project_id,kind,created_at DESC);
CREATE INDEX IF NOT EXISTS project_resources_catalog ON project_resources(resource_id);
COMMIT;
