-- Status: ephemeral updates (24h), visibility audience, views and reactions.

ALTER TABLE conversation_participants ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'member';

CREATE TABLE IF NOT EXISTS status_updates (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type        VARCHAR(20) NOT NULL CHECK (type IN ('text','image','video','voice')),
  text        TEXT,
  media_id    UUID,
  bg_color    VARCHAR(16),
  audience    VARCHAR(20) NOT NULL DEFAULT 'contacts'
              CHECK (audience IN ('contacts','contacts_except','selected')),
  audience_ids UUID[] NOT NULL DEFAULT '{}',
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS status_updates_author_idx ON status_updates (author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS status_updates_expires_idx ON status_updates (expires_at);

CREATE TABLE IF NOT EXISTS status_views (
  status_id  UUID NOT NULL REFERENCES status_updates (id) ON DELETE CASCADE,
  viewer_id  UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  viewed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (status_id, viewer_id)
);

CREATE TABLE IF NOT EXISTS status_reactions (
  status_id  UUID NOT NULL REFERENCES status_updates (id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  emoji      VARCHAR(8) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (status_id, user_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON status_updates, status_views, status_reactions TO lynk_app;

ALTER TABLE status_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE status_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE status_reactions ENABLE ROW LEVEL SECURITY;

-- Author can manage own statuses; readers see non-expired statuses (audience enforced in app).
DROP POLICY IF EXISTS status_updates_author ON status_updates;
CREATE POLICY status_updates_author ON status_updates
  FOR ALL
  USING (author_id = app_user_id())
  WITH CHECK (author_id = app_user_id());

DROP POLICY IF EXISTS status_updates_read ON status_updates;
CREATE POLICY status_updates_read ON status_updates
  FOR SELECT
  USING (expires_at > now());

DROP POLICY IF EXISTS status_views_own ON status_views;
CREATE POLICY status_views_own ON status_views
  FOR ALL
  USING (viewer_id = app_user_id())
  WITH CHECK (viewer_id = app_user_id());

DROP POLICY IF EXISTS status_reactions_own ON status_reactions;
CREATE POLICY status_reactions_own ON status_reactions
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());