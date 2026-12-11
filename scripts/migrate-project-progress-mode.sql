ALTER TABLE projects ADD COLUMN IF NOT EXISTS progress_mode TEXT NOT NULL DEFAULT 'auto'
  CHECK (progress_mode IN ('auto', 'manual'));
