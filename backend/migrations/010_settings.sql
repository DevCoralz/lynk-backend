-- Settings: user privacy, per-chat settings, per-channel settings.

CREATE TABLE IF NOT EXISTS user_settings (
  user_id             UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  last_seen_visibility VARCHAR(20) NOT NULL DEFAULT 'everyone'
                      CHECK (last_seen_visibility IN ('everyone','contacts','nobody')),
  profile_photo_visibility VARCHAR(20) NOT NULL DEFAULT 'everyone'
                      CHECK (profile_photo_visibility IN ('everyone','contacts','nobody')),
  status_visibility   VARCHAR(20) NOT NULL DEFAULT 'contacts'
                      CHECK (status_visibility IN ('contacts','contacts_except','selected','nobody')),
  read_receipts       BOOLEAN NOT NULL DEFAULT true,
  group_add_permission VARCHAR(20) NOT NULL DEFAULT 'everyone'
                      CHECK (group_add_permission IN ('everyone','contacts','nobody')),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_settings (
  user_id         UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  muted_until     TIMESTAMPTZ,
  pinned          BOOLEAN NOT NULL DEFAULT false,
  archived        BOOLEAN NOT NULL DEFAULT false,
  wallpaper       VARCHAR(64),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, conversation_id)
);

CREATE TABLE IF NOT EXISTS channel_settings (
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel_id UUID NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  muted_until TIMESTAMPTZ,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON user_settings, chat_settings, channel_settings TO lynk_app;

ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_settings_own ON user_settings;
CREATE POLICY user_settings_own ON user_settings
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

DROP POLICY IF EXISTS chat_settings_own ON chat_settings;
CREATE POLICY chat_settings_own ON chat_settings
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

DROP POLICY IF EXISTS channel_settings_own ON channel_settings;
CREATE POLICY channel_settings_own ON channel_settings
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());