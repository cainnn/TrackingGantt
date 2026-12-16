BEGIN;
-- Keep SMTP-only workspaces usable without copying or re-encrypting the secret.
ALTER TABLE team_mail_settings
  ADD COLUMN IF NOT EXISTS imap_host text,
  ADD COLUMN IF NOT EXISTS imap_username text,
  ADD COLUMN IF NOT EXISTS imap_port integer CHECK (imap_port BETWEEN 1 AND 65535),
  ADD COLUMN IF NOT EXISTS imap_tls text CHECK (imap_tls IN ('implicit', 'starttls')),
  ADD COLUMN IF NOT EXISTS revision uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS test_id uuid,
  ADD COLUMN IF NOT EXISTS test_at timestamptz,
  ADD COLUMN IF NOT EXISTS test_state text CHECK (test_state IN ('submitting','accepted','received','uncertain'));
COMMIT;
