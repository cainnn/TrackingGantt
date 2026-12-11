BEGIN;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS seat_limit integer CHECK(seat_limit >= 1);
ALTER TABLE project_memberships ADD COLUMN IF NOT EXISTS access_mode text NOT NULL DEFAULT 'edit' CHECK(access_mode IN ('view','edit'));
ALTER TABLE team_resources ADD COLUMN IF NOT EXISTS workdays integer[] NOT NULL DEFAULT ARRAY[1,2,3,4,5];
CREATE TABLE IF NOT EXISTS team_email_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES teams ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE CASCADE,
  email text NOT NULL,
  account_role text NOT NULL CHECK(account_role IN ('manager','member')),
  access_mode text NOT NULL CHECK(access_mode IN ('view','edit')),
  digest text UNIQUE NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','revoked')),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days'
);
CREATE UNIQUE INDEX IF NOT EXISTS pending_team_recipient ON team_email_invites(team_id,email,coalesce(project_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE status='pending';
CREATE OR REPLACE FUNCTION team_seats(workspace uuid)
RETURNS TABLE(active integer,reserved integer,seat_limit integer) LANGUAGE sql STABLE AS $$
  SELECT (SELECT count(*)::int FROM team_members m WHERE m.team_id=t.id),
    (SELECT count(DISTINCT i.email)::int FROM team_email_invites i WHERE i.team_id=t.id AND i.status='pending' AND i.expires_at>now() AND NOT EXISTS
      (SELECT 1 FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=t.id AND lower(trim(u.email))=i.email)), t.seat_limit
  FROM teams t WHERE t.id=workspace
$$;
CREATE OR REPLACE FUNCTION enforce_team_seats() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM teams WHERE id=NEW.team_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM team_seats(NEW.team_id) WHERE active+reserved>seat_limit) THEN
    RAISE EXCEPTION 'team seat limit reached' USING ERRCODE='23514', CONSTRAINT='team_seats_limit';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS check_team_member_seats ON team_members;
CREATE TRIGGER check_team_member_seats AFTER INSERT ON team_members FOR EACH ROW EXECUTE FUNCTION enforce_team_seats();
DROP TRIGGER IF EXISTS check_invite_seats ON team_email_invites;
CREATE TRIGGER check_invite_seats AFTER INSERT OR UPDATE OF expires_at ON team_email_invites FOR EACH ROW EXECUTE FUNCTION enforce_team_seats();
CREATE TABLE IF NOT EXISTS team_mail_settings(
  team_id uuid PRIMARY KEY REFERENCES teams ON DELETE CASCADE,
  sender text NOT NULL, username text NOT NULL, host text NOT NULL,
  port integer NOT NULL CHECK(port BETWEEN 1 AND 65535),
  tls text NOT NULL CHECK(tls IN ('implicit','starttls')),
  public_url text NOT NULL, secret text NOT NULL
);
COMMIT;
