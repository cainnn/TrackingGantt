BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-optional-assigned-passwords-v1'));

-- A task-assigned member may sign in with the initial password. Keep the
-- existing safeguards on privilege changes separate from a required reset.
-- Only migrate accounts actually created by the assignment workflow. A later
-- explicit reset request must survive a repeat deployment.
DO $upgrade$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='users' AND column_name='assigned_initial_password'
  ) THEN
    ALTER TABLE users ADD COLUMN assigned_initial_password boolean NOT NULL DEFAULT false;
    UPDATE users u SET must_change_password=false, assigned_initial_password=true
    WHERE u.must_change_password AND NOT u.pending_activation
      AND u.role='admin' AND u.email IS NULL AND u.view_project_id IS NULL
      AND EXISTS (
        SELECT 1 FROM project_assignment_registrations r,
          LATERAL jsonb_array_elements(r.changes) entry
        WHERE entry->>'userId'=u.id::text AND entry->'created'='true'::jsonb
      );
  END IF;
END
$upgrade$;
COMMIT;
