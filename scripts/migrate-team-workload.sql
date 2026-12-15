BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-team-workload-v1'));

-- Availability belongs to the team membership, not to the global login.
-- NULL keeps the existing project defaults for unconfigured members.
ALTER TABLE team_members ADD COLUMN IF NOT EXISTS workload_calendar jsonb
  CHECK (workload_calendar IS NULL OR jsonb_typeof(workload_calendar) = 'object');
ALTER TABLE team_members ADD COLUMN IF NOT EXISTS workload_revision integer NOT NULL DEFAULT 0;
ALTER TABLE virtual_assignments ADD COLUMN IF NOT EXISTS daily_hours jsonb
  CHECK (daily_hours IS NULL OR jsonb_typeof(daily_hours) = 'object');

COMMIT;
