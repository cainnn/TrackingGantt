BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-assigned-logins-v1'));

-- A task name does not supply a verified email address. Unique addresses
-- remain unique, while several accounts can have a missing address.
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

-- Keep only the approved assignment IDs and identity changes, never passwords.
CREATE TABLE IF NOT EXISTS project_assignment_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assignment_registrations_project
  ON project_assignment_registrations(project_id,created_at DESC);
COMMIT;
