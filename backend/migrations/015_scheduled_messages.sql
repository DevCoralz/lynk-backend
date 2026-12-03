CREATE TABLE IF NOT EXISTS scheduled_messages (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  sender_id      UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text           TEXT,
  media_id       UUID REFERENCES media (id) ON DELETE SET NULL,
  sticker_id     UUID REFERENCES stickers (id) ON DELETE SET NULL,
  view_once      BOOLEAN NOT NULL DEFAULT false,
  send_at        TIMESTAMPTZ NOT NULL,
  status         VARCHAR(20) NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','sent','cancelled','failed')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS scheduled_messages_pending_idx ON scheduled_messages (send_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS scheduled_messages_sender_idx ON scheduled_messages (sender_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON scheduled_messages TO lynk_app;

ALTER TABLE scheduled_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS scheduled_messages_own ON scheduled_messages;
CREATE POLICY scheduled_messages_own ON scheduled_messages
  FOR ALL
  USING (sender_id = app_user_id())
  WITH CHECK (sender_id = app_user_id());