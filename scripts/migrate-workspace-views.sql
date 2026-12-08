BEGIN;
CREATE TABLE IF NOT EXISTS workspace_comment_reads (
  entry_id uuid NOT NULL REFERENCES workspace_entries ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  PRIMARY KEY(entry_id,user_id)
);
CREATE INDEX IF NOT EXISTS workspace_messages_by_task ON workspace_entries(project_id,task_id,created_at DESC) WHERE kind='message';
COMMIT;
