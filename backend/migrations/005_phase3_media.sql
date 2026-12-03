-- Phase 3 schema: media storage backed by Telegram (MTProto).
-- Files are uploaded to a configured Telegram channel; we store the channel
-- message id plus metadata so we can fetch the bytes back on demand.

CREATE TABLE IF NOT EXISTS media (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  uploader_id         UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  telegram_message_id BIGINT NOT NULL,
  file_name           VARCHAR(255) NOT NULL,
  mime_type           VARCHAR(127) NOT NULL,
  size_bytes          INTEGER NOT NULL,  -- capped at 25 MB in the API
  kind                VARCHAR(20) NOT NULL DEFAULT 'document'
                      CHECK (kind IN ('image', 'video', 'audio', 'document')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS media_uploader_idx ON media (uploader_id);

-- Allow a message to carry one media attachment.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS media_id UUID REFERENCES media (id) ON DELETE SET NULL;

-- RLS: a user can only see and manage their own media rows. Cross-user
-- access (e.g. downloading a file attached to a shared conversation) is
-- checked at the application layer against conversation membership.
GRANT SELECT, INSERT, UPDATE, DELETE ON media TO lynk_app;

ALTER TABLE media ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS media_own ON media;
CREATE POLICY media_own ON media
  FOR ALL
  USING (uploader_id = app_user_id())
  WITH CHECK (uploader_id = app_user_id());

-- Recipients of a message can read its media row even though they did not
-- upload it. Safe against recursion: the messages policy only reads
-- conversation_participants, never media.
DROP POLICY IF EXISTS media_select_participant ON media;
CREATE POLICY media_select_participant ON media
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM messages msg
      JOIN conversation_participants cp ON cp.conversation_id = msg.conversation_id
      WHERE msg.media_id = media.id
        AND cp.user_id = app_user_id()
    )
  );
