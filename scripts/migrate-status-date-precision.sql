-- Older mixed-granularity installations can have timestamp tasks but date-only status dates.
DO $$
DECLARE
  col record;
BEGIN
  FOR col IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND data_type = 'date'
      AND (table_name, column_name) IN (
        ('projects', 'status_date'),
        ('project_versions', 'status_date'),
        ('task_change_log', 'status_date_at_change')
      )
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN %I TYPE timestamp USING %I::timestamp',
                   current_schema(), col.table_name, col.column_name, col.column_name);
  END LOOP;
END $$;
