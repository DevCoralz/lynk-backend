-- Contacts & blocks (migration 021).

CREATE TABLE IF NOT EXISTS contacts (
  owner_id        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  contact_user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, contact_user_id),
  CHECK (owner_id <> contact_user_id)
);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id  UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  blocked_id  UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

ALTER TABLE user_settings
  ADD COLUMN IF NOT EXISTS message_permission VARCHAR(20) NOT NULL DEFAULT 'everyone'
  CHECK (message_permission IN ('everyone','contacts','nobody'));

GRANT SELECT, INSERT, UPDATE, DELETE ON contacts, blocks TO lynk_app;

ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contacts_own ON contacts;
CREATE POLICY contacts_own ON contacts
  FOR ALL
  USING (owner_id = app_user_id())
  WITH CHECK (owner_id = app_user_id());

DROP POLICY IF EXISTS blocks_own ON blocks;
CREATE POLICY blocks_own ON blocks
  FOR ALL
  USING (blocker_id = app_user_id())
  WITH CHECK (blocker_id = app_user_id());