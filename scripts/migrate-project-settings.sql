-- NULL keeps existing projects on their previous scheduling and costing rules.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS project_settings JSONB;
