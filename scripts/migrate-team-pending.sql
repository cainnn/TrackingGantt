BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-team-pending-v1'));

-- A pending member already owns the ID used in schedules and assignments.
-- No session can be issued until a bound invitation sets a real password.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_activation boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pending_created_by uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE team_email_invites ADD COLUMN IF NOT EXISTS activation_user_id uuid REFERENCES users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_activation_link ON team_email_invites(activation_user_id)
  WHERE activation_user_id IS NOT NULL AND status='pending';

-- Preserve historical email spellings and even ambiguous legacy records.
-- Future registrations must not claim the same mailbox with different casing
-- before or after activation. This index is deliberately non-unique.
CREATE INDEX IF NOT EXISTS users_email_lookup ON users (lower(trim(email)));
CREATE OR REPLACE FUNCTION protect_pending_email() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE normalized text := lower(trim(NEW.email));
BEGIN
  IF TG_OP='UPDATE' AND lower(trim(OLD.email))=normalized THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(normalized));
  IF EXISTS (SELECT FROM users u WHERE u.id<>NEW.id AND lower(trim(u.email))=normalized) THEN
    RAISE EXCEPTION 'Email already reserved' USING ERRCODE='23505',CONSTRAINT='pending_email_reserved';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_pending_email ON users;
CREATE TRIGGER guard_pending_email BEFORE INSERT OR UPDATE OF email ON users
  FOR EACH ROW EXECUTE FUNCTION protect_pending_email();

-- Removing a project grant must invalidate a previously copied activation
-- link, even when the member is later added back to the same project.
CREATE OR REPLACE FUNCTION revoke_project_activation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE team_email_invites SET status='revoked'
    WHERE project_id=OLD.project_id AND activation_user_id=OLD.user_id AND status='pending';
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS revoke_project_activation ON project_memberships;
CREATE TRIGGER revoke_project_activation AFTER DELETE ON project_memberships
  FOR EACH ROW EXECUTE FUNCTION revoke_project_activation();

-- Reserve one seat per pending account, independent of the number of projects.
-- Expiring a link does not discard the member's assignments or free their seat.
CREATE OR REPLACE FUNCTION team_seats(workspace uuid)
RETURNS TABLE(active integer,reserved integer,seat_limit integer) LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*)::int FROM team_members m JOIN users u ON u.id=m.user_id
          WHERE m.team_id=t.id AND NOT u.pending_activation),
    (SELECT count(*)::int FROM team_members m JOIN users u ON u.id=m.user_id
          WHERE m.team_id=t.id AND u.pending_activation) +
    (SELECT count(DISTINCT i.email)::int FROM team_email_invites i
          WHERE i.team_id=t.id AND i.status='pending' AND i.expires_at>now()
            AND NOT EXISTS (SELECT 1 FROM team_members m JOIN users u ON u.id=m.user_id
                            WHERE m.team_id=t.id AND lower(trim(u.email))=i.email)), t.seat_limit
  FROM teams t WHERE t.id=workspace
$$;
COMMIT;
