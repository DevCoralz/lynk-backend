-- Reactions on any message, plus sticker packs/favorites.

CREATE TABLE IF NOT EXISTS message_reactions (
  message_id UUID NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  emoji      VARCHAR(16) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS message_reactions_msg_idx ON message_reactions (message_id);

CREATE TABLE IF NOT EXISTS sticker_packs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       VARCHAR(64) NOT NULL,
  author_id  UUID REFERENCES users (id) ON DELETE SET NULL,
  is_official BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stickers (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pack_id   UUID NOT NULL REFERENCES sticker_packs (id) ON DELETE CASCADE,
  media_id  UUID REFERENCES media (id) ON DELETE SET NULL,
  emoji_tag VARCHAR(16),
  position  INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS stickers_pack_idx ON stickers (pack_id, position);

CREATE TABLE IF NOT EXISTS sticker_favorites (
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  sticker_id UUID NOT NULL REFERENCES stickers (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, sticker_id)
);

CREATE TABLE IF NOT EXISTS user_sticker_packs (
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  pack_id UUID NOT NULL REFERENCES sticker_packs (id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, pack_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON message_reactions, sticker_packs, stickers, sticker_favorites, user_sticker_packs TO lynk_app;

ALTER TABLE message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sticker_packs ENABLE ROW LEVEL SECURITY;
ALTER TABLE stickers ENABLE ROW LEVEL SECURITY;
ALTER TABLE sticker_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sticker_packs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS message_reactions_all ON message_reactions;
CREATE POLICY message_reactions_all ON message_reactions
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

DROP POLICY IF EXISTS sticker_packs_read ON sticker_packs;
CREATE POLICY sticker_packs_read ON sticker_packs
  FOR SELECT USING (true);

DROP POLICY IF EXISTS sticker_packs_write ON sticker_packs;
CREATE POLICY sticker_packs_write ON sticker_packs
  FOR ALL
  USING (author_id = app_user_id())
  WITH CHECK (author_id = app_user_id());

DROP POLICY IF EXISTS stickers_read ON stickers;
CREATE POLICY stickers_read ON stickers
  FOR SELECT USING (true);

DROP POLICY IF EXISTS stickers_write ON stickers;
CREATE POLICY stickers_write ON stickers
  FOR ALL
  USING (EXISTS (SELECT 1 FROM sticker_packs p WHERE p.id = stickers.pack_id AND p.author_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM sticker_packs p WHERE p.id = stickers.pack_id AND p.author_id = app_user_id()));

DROP POLICY IF EXISTS sticker_favorites_own ON sticker_favorites;
CREATE POLICY sticker_favorites_own ON sticker_favorites
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

DROP POLICY IF EXISTS user_sticker_packs_own ON user_sticker_packs;
CREATE POLICY user_sticker_packs_own ON user_sticker_packs
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());