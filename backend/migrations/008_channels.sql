-- Channels: public one-way broadcast channels.

CREATE TABLE IF NOT EXISTS channels (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        VARCHAR(64) NOT NULL,
  username    VARCHAR(32) UNIQUE,
  description VARCHAR(512),
  avatar_url  VARCHAR(2048),
  is_public   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channels_owner_idx ON channels (owner_id);

CREATE TABLE IF NOT EXISTS channel_followers (
  channel_id UUID NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       VARCHAR(20) NOT NULL DEFAULT 'follower'
             CHECK (role IN ('follower','admin','owner')),
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX IF NOT EXISTS channel_followers_user_idx ON channel_followers (user_id);

CREATE TABLE IF NOT EXISTS channel_posts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id  UUID NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  author_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text        TEXT,
  media_id    UUID,
  views_count INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_posts_channel_idx ON channel_posts (channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS channel_reactions (
  post_id    UUID NOT NULL REFERENCES channel_posts (id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  emoji      VARCHAR(8) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON channels, channel_followers, channel_posts, channel_reactions TO lynk_app;

ALTER TABLE channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_followers ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_reactions ENABLE ROW LEVEL SECURITY;

-- Channels readable by everyone if public; owner manages.
DROP POLICY IF EXISTS channels_read ON channels;
CREATE POLICY channels_read ON channels
  FOR SELECT USING (is_public OR EXISTS (
    SELECT 1 FROM channel_followers f WHERE f.channel_id = channels.id AND f.user_id = app_user_id()
  ));

DROP POLICY IF EXISTS channels_owner_write ON channels;
CREATE POLICY channels_owner_write ON channels
  FOR ALL
  USING (owner_id = app_user_id())
  WITH CHECK (owner_id = app_user_id());

DROP POLICY IF EXISTS channel_followers_own ON channel_followers;
CREATE POLICY channel_followers_own ON channel_followers
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

DROP POLICY IF EXISTS channel_posts_read ON channel_posts;
CREATE POLICY channel_posts_read ON channel_posts
  FOR SELECT USING (EXISTS (
    SELECT 1 FROM channels c WHERE c.id = channel_posts.channel_id AND (c.is_public OR EXISTS (
      SELECT 1 FROM channel_followers f WHERE f.channel_id = c.id AND f.user_id = app_user_id()
    ))
  ));

DROP POLICY IF EXISTS channel_posts_author ON channel_posts;
CREATE POLICY channel_posts_author ON channel_posts
  FOR ALL
  USING (author_id = app_user_id())
  WITH CHECK (author_id = app_user_id());

DROP POLICY IF EXISTS channel_reactions_own ON channel_reactions;
CREATE POLICY channel_reactions_own ON channel_reactions
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());