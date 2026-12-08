BEGIN;
SELECT pg_advisory_xact_lock(hashtext('workspace-unique-admin-v1'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_migrations WHERE name='workspace-unique-admin-v1') THEN
    IF (SELECT count(*) FROM users WHERE lower(username)='admin') <> 1
       OR NOT EXISTS (SELECT 1 FROM users WHERE username='admin') THEN
      RAISE EXCEPTION 'Expected one canonical admin account before transferring system privileges';
    END IF;
    UPDATE team_members m SET role='member' FROM users u,teams t
      WHERE m.user_id=u.id AND m.team_id=t.id AND t.legacy AND u.role='administrator' AND u.username<>'admin';
    UPDATE users SET role='admin' WHERE role='administrator' AND username<>'admin';
    UPDATE users SET role='administrator' WHERE username='admin';
    INSERT INTO team_members(team_id,user_id,role)
      SELECT t.id,u.id,'owner' FROM teams t CROSS JOIN users u WHERE t.legacy AND u.username='admin'
      ON CONFLICT(team_id,user_id) DO UPDATE SET role='owner';
    ALTER TABLE users ADD CONSTRAINT users_system_admin CHECK ((role='administrator') = (username='admin'));
    INSERT INTO app_migrations(name) VALUES('workspace-unique-admin-v1');
  END IF;
END $$;
COMMIT;
