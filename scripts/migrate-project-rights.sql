BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-project-rights-v1'));
-- Keep legacy edit/view grants intact. Old clients see collaborators as view-only
-- and cannot accidentally submit a whole plan from a filtered task list.
ALTER TABLE project_memberships ADD COLUMN IF NOT EXISTS project_right text
  CHECK ((project_right IN ('admin','editor') AND access_mode='edit')
      OR (project_right IN ('advanced','limited','commenter') AND access_mode='view'));
ALTER TABLE team_email_invites ADD COLUMN IF NOT EXISTS project_right text
  CHECK (project_id IS NOT NULL AND ((project_right IN ('admin','editor') AND access_mode='edit')
       OR (project_right IN ('advanced','limited','commenter') AND access_mode='view')) OR project_right IS NULL);
ALTER TABLE team_email_invites ADD COLUMN IF NOT EXISTS conversion_resource_id uuid;
ALTER TABLE team_email_invites ADD COLUMN IF NOT EXISTS invited_by uuid;
ALTER TABLE team_email_invites ADD COLUMN IF NOT EXISTS sent_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS pending_resource_conversion
  ON team_email_invites(project_id,conversion_resource_id)
  WHERE conversion_resource_id IS NOT NULL AND status='pending';

-- Dropping an allocation source must never turn a conversion into an ordinary
-- invitation. Re-linking the resource requires an explicit new invitation.
CREATE OR REPLACE FUNCTION cancel_pending_conversion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE team_email_invites SET status='revoked'
    WHERE project_id=OLD.project_id AND conversion_resource_id=OLD.resource_id AND status='pending';
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS cancel_pending_conversion ON project_resources;
CREATE TRIGGER cancel_pending_conversion AFTER DELETE ON project_resources
  FOR EACH ROW EXECUTE FUNCTION cancel_pending_conversion();

CREATE TABLE IF NOT EXISTS task_assignment_notices (
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  PRIMARY KEY(project_id,user_id,task_id),
  FOREIGN KEY(project_id,user_id) REFERENCES project_memberships(project_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS assignment_notices_owner ON task_assignment_notices(user_id,assigned_at DESC);
-- Use the canonical ID-based people list across the editor, bulk import and conversion.
-- Renaming a resource or adjusting hours does not issue another notice.
CREATE OR REPLACE FUNCTION sync_assignment_notices() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.task_meta IS NOT DISTINCT FROM NEW.task_meta THEN RETURN NEW; END IF;
  DELETE FROM task_assignment_notices n WHERE n.project_id=NEW.project_id
    AND NOT coalesce((NEW.task_meta->n.task_id::text->'people')
      @> jsonb_build_array(jsonb_build_object('userId',n.user_id::text)),false);
  INSERT INTO task_assignment_notices(project_id,user_id,task_id)
    SELECT NEW.project_id,m.user_id,t.id
    FROM jsonb_each(NEW.task_meta) AS entry
    JOIN tasks t ON t.project_id=NEW.project_id AND t.id::text=entry.key AND NOT t.is_deleted
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(entry.value->'people')='array'
       THEN entry.value->'people' ELSE '[]'::jsonb END) person
    JOIN project_memberships m ON m.project_id=NEW.project_id AND m.user_id::text=person->>'userId'
    WHERE TG_OP='INSERT' OR NOT coalesce((OLD.task_meta->entry.key->'people')
      @> jsonb_build_array(jsonb_build_object('userId',m.user_id::text)),false)
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS sync_assignment_notices ON project_workspace;
CREATE TRIGGER sync_assignment_notices AFTER INSERT OR UPDATE OF task_meta ON project_workspace
  FOR EACH ROW EXECUTE FUNCTION sync_assignment_notices();
COMMIT;
