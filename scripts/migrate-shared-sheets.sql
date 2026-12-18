BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-shared-sheets-v1'));

-- One catalog entry represents a shared workbook. A grant covers all its tabs.
CREATE TABLE IF NOT EXISTS project_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  audience text NOT NULL DEFAULT 'project' CHECK (audience IN ('project','selected')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  creator_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (project_id,id)
);
CREATE INDEX IF NOT EXISTS project_sheets_catalog ON project_sheets(project_id,created_at,id);

-- Tabs share the workbook ACL. Each has independent values, structure and
-- formatting versions so unrelated edits never replace a whole workbook.
CREATE TABLE IF NOT EXISTS project_sheet_tabs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id uuid NOT NULL REFERENCES project_sheets(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 31),
  sort_index integer NOT NULL DEFAULT 0,
  row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 2000),
  column_count integer NOT NULL CHECK (column_count BETWEEN 1 AND 52),
  cells jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(cells)='object'),
  formatting jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(formatting)='object'),
  layout_version integer NOT NULL DEFAULT 1 CHECK (layout_version>0),
  design_version integer NOT NULL DEFAULT 1 CHECK (design_version>0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  archived_at timestamptz,
  UNIQUE(sheet_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS project_sheet_tab_names ON project_sheet_tabs(sheet_id,lower(name));

-- Upgrade the original single-grid preview in place. Keep its old columns.
DO $upgrade$
BEGIN
  IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='project_sheets' AND column_name='cells') THEN
    INSERT INTO project_sheet_tabs(id,sheet_id,name,row_count,column_count,cells,layout_version,revision,formatting,design_version)
      SELECT s.id,s.id,'工作表1',s.row_count,s.column_count,s.cells,s.layout_version,s.revision,
        coalesce(to_jsonb(s)->'formatting','{}'::jsonb),coalesce((to_jsonb(s)->>'design_version')::integer,1)
      FROM project_sheets s WHERE NOT EXISTS(SELECT 1 FROM project_sheet_tabs t WHERE t.sheet_id=s.id);
    ALTER TABLE project_sheets ALTER COLUMN row_count SET DEFAULT 100, ALTER COLUMN column_count SET DEFAULT 26;
  END IF;
END
$upgrade$;

-- Explicit access belongs to a current project member. Leaving a project also
-- removes these grants so rejoining does not restore private sheet access.
CREATE TABLE IF NOT EXISTS project_sheet_grants (
  project_id uuid NOT NULL,
  sheet_id uuid NOT NULL,
  user_id uuid NOT NULL,
  access text NOT NULL CHECK (access IN ('view','edit')),
  PRIMARY KEY (sheet_id,user_id),
  FOREIGN KEY (project_id,sheet_id) REFERENCES project_sheets(project_id,id) ON DELETE CASCADE,
  FOREIGN KEY (project_id,user_id) REFERENCES project_memberships(project_id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS project_sheet_grants_member ON project_sheet_grants(project_id,user_id);

-- Store the action and affected range, never old cell contents or credentials.
CREATE TABLE IF NOT EXISTS project_sheet_events (
  sheet_id uuid NOT NULL REFERENCES project_sheets(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  summary text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sheet_id,revision),
  UNIQUE (sheet_id,request_id)
);

CREATE TABLE IF NOT EXISTS project_sheet_presence (
  sheet_id uuid NOT NULL REFERENCES project_sheets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cell text NOT NULL CHECK (length(cell) BETWEEN 2 AND 6),
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sheet_id,user_id)
);
CREATE INDEX IF NOT EXISTS project_sheet_presence_ttl ON project_sheet_presence(seen_at);
ALTER TABLE project_sheet_presence ADD COLUMN IF NOT EXISTS tab_id uuid REFERENCES project_sheet_tabs(id) ON DELETE CASCADE;
COMMIT;
