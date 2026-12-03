CREATE TABLE IF NOT EXISTS channel_post_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES channel_posts (id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS channel_post_comments_post_idx ON channel_post_comments (post_id, created_at DESC);

CREATE TABLE IF NOT EXISTS channel_follower_events (
  channel_id UUID NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event VARCHAR(20) NOT NULL CHECK (event IN ('followed','unfollowed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_follower_events_channel_idx ON channel_follower_events (channel_id, created_at DESC);

ALTER TABLE channel_posts ADD COLUMN IF NOT EXISTS view_count BIGINT NOT NULL DEFAULT 0;

-- channel-level comments toggle
ALTER TABLE channels ADD COLUMN IF NOT EXISTS comments_enabled BOOLEAN NOT NULL DEFAULT true;

GRANT SELECT, INSERT, UPDATE, DELETE ON channel_post_comments, channel_follower_events TO lynk_app;

ALTER TABLE channel_post_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_follower_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS channel_post_comments_read ON channel_post_comments;
CREATE POLICY channel_post_comments_read ON channel_post_comments
  FOR SELECT USING (deleted_at IS NULL);

DROP POLICY IF EXISTS channel_post_comments_write ON channel_post_comments;
CREATE POLICY channel_post_comments_write ON channel_post_comments
  FOR ALL
  USING (author_id = app_user_id())
  WITH CHECK (author_id = app_user_id());

DROP POLICY IF EXISTS channel_follower_events_all ON channel_follower_events;
CREATE POLICY channel_follower_events_all ON channel_follower_events
  FOR ALL
  USING (true)
  WITH CHECK (true);