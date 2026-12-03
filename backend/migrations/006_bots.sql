-- Bot platform: a bot is a shadow user, so it can chat exactly like a person.
-- Messages carry an optional inline keyboard, and media-only messages have no text.

-- Every participant bumps last_message_at when they send, not just the
-- creator, so the update policy now checks membership instead of authorship.
DROP POLICY IF EXISTS conversations_participant_all ON conversations;

DROP POLICY IF EXISTS conversations_participant_select ON conversations;
CREATE POLICY conversations_participant_select ON conversations
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id = conversations.id AND p.user_id = app_user_id()
    )
  );

DROP POLICY IF EXISTS conversations_participant_insert ON conversations;
CREATE POLICY conversations_participant_insert ON conversations
  FOR INSERT
  WITH CHECK (created_by = app_user_id());

DROP POLICY IF EXISTS conversations_participant_update ON conversations;
CREATE POLICY conversations_participant_update ON conversations
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id = conversations.id AND p.user_id = app_user_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id = conversations.id AND p.user_id = app_user_id()
    )
  );

DROP POLICY IF EXISTS conversations_participant_delete ON conversations;
CREATE POLICY conversations_participant_delete ON conversations
  FOR DELETE
  USING (created_by = app_user_id());

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_bot BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_text_check;
ALTER TABLE messages ADD CONSTRAINT messages_text_check
  CHECK (char_length(text) BETWEEN 0 AND 5000);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_markup JSONB;

CREATE TABLE IF NOT EXISTS bots (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  owner_id           UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  username           VARCHAR(30) NOT NULL,
  name               VARCHAR(64) NOT NULL,
  description        VARCHAR(512),
  token_hash         VARCHAR(64) NOT NULL UNIQUE,
  webhook_url        VARCHAR(2048),
  webhook_secret     VARCHAR(256),
  commands           JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_error_message TEXT,
  last_error_at      TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS bots_username_lower_unique ON bots (lower(username));
CREATE INDEX IF NOT EXISTS bots_owner_idx ON bots (owner_id);

-- Updates queue: Bot API getUpdates and webhook delivery read from here.
-- Rows stay until the bot confirms them with an offset, so nothing is lost.
CREATE TABLE IF NOT EXISTS bot_updates (
  update_id    BIGSERIAL PRIMARY KEY,
  bot_id       UUID NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
  payload      JSONB NOT NULL,
  delivered_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bot_updates_queue_idx ON bot_updates (bot_id, update_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON bots TO lynk_app;

ALTER TABLE bots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bots_owner ON bots;
CREATE POLICY bots_owner ON bots
  FOR ALL
  USING (owner_id = app_user_id())
  WITH CHECK (owner_id = app_user_id());
