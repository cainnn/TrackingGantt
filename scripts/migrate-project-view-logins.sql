BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-project-view-logins-v1'));

-- A viewer authenticates through the regular login, but has no membership.
-- The binding is removed with its project. Suspending it reserves the login.
ALTER TABLE users ADD COLUMN IF NOT EXISTS view_project_id uuid REFERENCES projects(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS one_view_login_per_project
  ON users(view_project_id) WHERE view_project_id IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='users'::regclass AND conname='project_view_only') THEN
    ALTER TABLE users ADD CONSTRAINT project_view_only CHECK (view_project_id IS NULL OR
      (role='view' AND email IS NULL AND NOT pending_activation AND NOT must_change_password AND merged_into IS NULL));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS project_view_login_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('create','reset','disable','enable')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Neither a legacy grant nor a team invitation may turn a view login into a resource.
CREATE OR REPLACE FUNCTION reject_view_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id AND view_project_id IS NOT NULL) THEN
    RAISE EXCEPTION '项目查看账号不能作为成员或任务负责人'
      USING ERRCODE='23514',CONSTRAINT='project_view_not_assignable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS view_login_not_member ON team_members;
CREATE TRIGGER view_login_not_member BEFORE INSERT OR UPDATE OF user_id ON team_members
  FOR EACH ROW EXECUTE FUNCTION reject_view_membership();
DROP TRIGGER IF EXISTS view_login_not_member ON project_memberships;
CREATE TRIGGER view_login_not_member BEFORE INSERT OR UPDATE OF user_id ON project_memberships
  FOR EACH ROW EXECUTE FUNCTION reject_view_membership();

-- Text labels are local to a workspace. Never reserve a person's name in an
-- unrelated tenant. User ID checks apply across all workspaces.
CREATE OR REPLACE FUNCTION project_view_name(workspace_id uuid, label text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM users u JOIN projects p ON p.id=u.view_project_id
    WHERE p.team_id=workspace_id AND lower(u.username)=lower(trim(label)))
$$;

-- Cover free-text and imported assignments too. Skip unrelated date/plan updates.
CREATE OR REPLACE FUNCTION reject_view_assignee() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.assignee IS NOT DISTINCT FROM OLD.assignee
    AND NEW.project_id=OLD.project_id AND NEW.is_deleted=OLD.is_deleted THEN RETURN NEW; END IF;
  IF NOT NEW.is_deleted AND nullif(trim(NEW.assignee),'') IS NOT NULL AND
     project_view_name((SELECT team_id FROM projects WHERE id=NEW.project_id),NEW.assignee) THEN
    RAISE EXCEPTION '项目查看账号不能被分配任务'
      USING ERRCODE='23514',CONSTRAINT='project_view_not_assignable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS view_login_not_assignee ON tasks;
CREATE TRIGGER view_login_not_assignee BEFORE INSERT OR UPDATE OF assignee,project_id,is_deleted ON tasks
  FOR EACH ROW EXECUTE FUNCTION reject_view_assignee();

CREATE OR REPLACE FUNCTION reject_view_resource() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF project_view_name(NEW.team_id, NEW.name) THEN
    RAISE EXCEPTION '项目查看账号不能作为虚拟资源'
      USING ERRCODE='23514',CONSTRAINT='project_view_not_assignable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS view_login_not_resource ON team_resources;
CREATE TRIGGER view_login_not_resource BEFORE INSERT OR UPDATE OF name,team_id ON team_resources
  FOR EACH ROW EXECUTE FUNCTION reject_view_resource();

CREATE OR REPLACE FUNCTION reject_view_allocations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE view_project_id IS NOT NULL) THEN RETURN NEW; END IF;
  IF (TG_OP='INSERT' OR NEW.resources IS DISTINCT FROM OLD.resources) AND EXISTS (
    SELECT 1 FROM projects p CROSS JOIN LATERAL jsonb_array_elements(NEW.resources) r
    WHERE p.id=NEW.project_id AND project_view_name(p.team_id,r->>'name')
  ) THEN
    RAISE EXCEPTION '项目查看账号不能作为人员资源'
      USING ERRCODE='23514',CONSTRAINT='project_view_not_assignable';
  END IF;
  IF TG_OP='UPDATE' AND OLD.task_meta IS NOT DISTINCT FROM NEW.task_meta THEN RETURN NEW; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(NEW.task_meta) entry
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(entry.value->'people')='array'
      THEN entry.value->'people' ELSE '[]'::jsonb END) person
    JOIN users u ON u.id::text=lower(person->>'userId') WHERE u.view_project_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION '项目查看账号不能被分配任务'
      USING ERRCODE='23514',CONSTRAINT='project_view_not_assignable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS view_login_not_allocated ON project_workspace;
CREATE TRIGGER view_login_not_allocated BEFORE INSERT OR UPDATE OF task_meta,resources ON project_workspace
  FOR EACH ROW EXECUTE FUNCTION reject_view_allocations();

-- Archiving revokes open sessions, even if the project is later restored.
CREATE OR REPLACE FUNCTION invalidate_project_view_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.archived_at IS DISTINCT FROM OLD.archived_at THEN
    UPDATE users SET session_version=session_version+1 WHERE view_project_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS view_login_archive ON projects;
CREATE TRIGGER view_login_archive AFTER UPDATE OF archived_at ON projects
  FOR EACH ROW EXECUTE FUNCTION invalidate_project_view_sessions();
COMMIT;
