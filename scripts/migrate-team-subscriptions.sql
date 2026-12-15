BEGIN;
SELECT pg_advisory_xact_lock(hashtext('gantt-team-subscriptions-v1'));
LOCK TABLE teams IN SHARE ROW EXCLUSIVE MODE;

-- Seats live in teams.seat_limit so accepted memberships, reservations and
-- plan changes use one counter and serialize on the same team row.
CREATE TABLE IF NOT EXISTS team_subscriptions (
  team_id uuid PRIMARY KEY REFERENCES teams ON DELETE CASCADE,
  plan text NOT NULL DEFAULT 'trial' CHECK (plan IN ('legacy','trial','core','advanced','business','enterprise')),
  cycle text CHECK (cycle IN ('annual','monthly')),
  anchor_at timestamptz NOT NULL DEFAULT now(),
  period_start timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz DEFAULT now()+interval '336 hours',
  auto_renew boolean NOT NULL DEFAULT false,
  total_cents bigint NOT NULL DEFAULT 0 CHECK(total_cents BETWEEN 0 AND 9007199254740991),
  balance_cents bigint NOT NULL DEFAULT 0 CHECK(balance_cents BETWEEN 0 AND 9007199254740991),
  legacy_eligible boolean NOT NULL DEFAULT false,
  legacy_limit integer CHECK(legacy_limit>=1),
  revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
  CHECK (period_start>=anchor_at AND (ends_at IS NULL OR ends_at>period_start)),
  CHECK ((plan='legacy')=(ends_at IS NULL) AND (plan<>'legacy' OR legacy_eligible)),
  CHECK ((plan IN ('trial','legacy') AND cycle IS NULL AND NOT auto_renew AND total_cents=0 AND balance_cents=0)
     OR (plan NOT IN ('trial','legacy') AND cycle IS NOT NULL AND total_cents>0)),
  CHECK (plan<>'enterprise' OR cycle='annual')
);

CREATE TABLE IF NOT EXISTS team_subscription_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES teams ON DELETE CASCADE,
  plan text NOT NULL CHECK (plan IN ('core','advanced','business','enterprise')),
  cycle text NOT NULL CHECK (cycle IN ('annual','monthly')),
  seats integer NOT NULL CHECK (seats BETWEEN 1 AND 1000000),
  auto_renew boolean NOT NULL,
  total_cents bigint NOT NULL CHECK(total_cents BETWEEN 1 AND 9007199254740991),
  requested_by uuid REFERENCES users ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','withdrawn','declined')),
  decided_by uuid REFERENCES users ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text NOT NULL DEFAULT '' CHECK(length(decision_note)<=300),
  CHECK ((state='pending')=(decided_at IS NULL)),
  CHECK (plan<>'enterprise' OR cycle='annual'),
  CHECK (seats%5=0 OR (seats=1 AND plan<>'enterprise' AND cycle='annual'))
);
CREATE UNIQUE INDEX IF NOT EXISTS team_subscription_pending ON team_subscription_requests(team_id) WHERE state='pending';

CREATE TABLE IF NOT EXISTS team_subscription_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams ON DELETE CASCADE,
  actor_id uuid REFERENCES users ON DELETE SET NULL,
  happened_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK(kind IN ('apply','withdraw','decline','activate','enable','cancel','renew','restore')),
  detail jsonb NOT NULL CHECK(jsonb_typeof(detail)='object')
);
CREATE INDEX IF NOT EXISTS team_subscription_history ON team_subscription_events(team_id,id DESC);

-- Grandfather only workspaces present during the first upgrade. Never restart
-- an expired trial, or grant lifetime access, when migrations are replayed.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_migrations WHERE name='team-subscriptions-v1') THEN
    INSERT INTO team_subscriptions(team_id,plan,ends_at,legacy_eligible,legacy_limit)
      SELECT id,'legacy',NULL,true,seat_limit FROM teams ON CONFLICT DO NOTHING;
    INSERT INTO app_migrations(name) VALUES('team-subscriptions-v1');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION start_team_trial() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO team_subscriptions(team_id) VALUES(NEW.id);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS create_team_subscription ON teams;
CREATE TRIGGER create_team_subscription AFTER INSERT ON teams FOR EACH ROW EXECUTE FUNCTION start_team_trial();

CREATE OR REPLACE FUNCTION team_has_access(workspace uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM team_subscriptions
    WHERE team_id=workspace AND (plan='legacy' OR auto_renew OR ends_at>now()))
$$;
COMMIT;
