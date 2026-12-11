-- Update the mode only. Existing schedules, baselines and progress snapshots retain their timestamps.
BEGIN;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS time_granularity VARCHAR(10) DEFAULT 'day';
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_time_granularity_check;
UPDATE projects SET time_granularity = 'day' WHERE time_granularity IS NULL;
UPDATE projects SET time_granularity = 'hour' WHERE time_granularity = 'minute';
ALTER TABLE projects ALTER COLUMN time_granularity SET NOT NULL;
ALTER TABLE projects ADD CONSTRAINT projects_time_granularity_check CHECK (time_granularity IN ('day','hour'));
COMMIT;
