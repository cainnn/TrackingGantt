-- A corrected predecessor may legitimately leave a gap or overlap. Keep
-- the exact relationship and dates that were reviewed, not a general waiver.
ALTER TABLE dependencies ADD COLUMN IF NOT EXISTS retained_schedule text;

-- Separate from replaceable project_versions and from the fixed plan baseline.
-- A retry uses the same id. A new review of the same cutoff gets a new number.
CREATE TABLE IF NOT EXISTS project_status_versions (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_number integer NOT NULL CHECK (version_number > 0),
  status_date timestamp without time zone NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note text NOT NULL DEFAULT '',
  request_hash text NOT NULL,
  summary jsonb NOT NULL,
  snapshot jsonb NOT NULL,
  UNIQUE (project_id, version_number)
);
CREATE INDEX IF NOT EXISTS project_status_versions_date_idx
  ON project_status_versions (project_id, status_date DESC, version_number DESC);

-- Project-scoped ability to sign off progress, never workspace administration.
-- Revoking membership also revokes sign-off, even if the user is re-added.
CREATE TABLE IF NOT EXISTS project_status_managers (
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (project_id, user_id) REFERENCES project_memberships(project_id, user_id) ON DELETE CASCADE
);
