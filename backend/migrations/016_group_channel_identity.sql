ALTER TABLE groups ADD COLUMN IF NOT EXISTS avatar_media_id UUID REFERENCES media (id) ON DELETE SET NULL;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS invite_code VARCHAR(16) UNIQUE;
ALTER TABLE groups ADD COLUMN IF NOT EXISTS join_policy VARCHAR(20) NOT NULL DEFAULT 'invite_only'
  CHECK (join_policy IN ('invite_only','open_with_link','approval_required'));

ALTER TABLE channels ADD COLUMN IF NOT EXISTS avatar_media_id UUID REFERENCES media (id) ON DELETE SET NULL;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS invite_code VARCHAR(16) UNIQUE;

CREATE TABLE IF NOT EXISTS group_join_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES groups (conversation_id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
         CHECK (status IN ('pending','approved','denied')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, user_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON group_join_requests TO lynk_app;

ALTER TABLE group_join_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS group_join_requests_read ON group_join_requests;
CREATE POLICY group_join_requests_read ON group_join_requests
  FOR SELECT USING (EXISTS (
    SELECT 1 FROM conversation_participants p
    WHERE p.conversation_id = group_join_requests.conversation_id AND p.user_id = app_user_id()
  ));

DROP POLICY IF EXISTS group_join_requests_write ON group_join_requests;
CREATE POLICY group_join_requests_write ON group_join_requests
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());