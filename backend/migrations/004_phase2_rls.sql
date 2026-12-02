-- Phase 2 row level security. Same model as Phase 1: the app connects as
-- `lynk_app`, so a missing WHERE clause can only reach the current user's rows.

CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON conversations, conversation_participants, messages
  TO lynk_app;

ALTER TABLE conversations             ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages                  ENABLE ROW LEVEL SECURITY;

-- -------------------------------------------------------- conversations
-- A conversation is visible only to its participants; only the creator can insert.
DROP POLICY IF EXISTS conversations_participant_all ON conversations;
CREATE POLICY conversations_participant_all ON conversations
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id = conversations.id
        AND p.user_id = app_user_id()
    )
  )
  WITH CHECK (created_by = app_user_id());

-- -------------------------------------------------- conversation_participants
-- No subquery here on purpose: conversations' policy reads this table, so a
-- back-reference would make the two policies recurse.
DROP POLICY IF EXISTS conversation_participants_own ON conversation_participants;
CREATE POLICY conversation_participants_own ON conversation_participants
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

-- ---------------------------------------------------------------- messages
-- Reading needs membership; writing additionally needs to be the sender.
DROP POLICY IF EXISTS messages_select_participant ON messages;
CREATE POLICY messages_select_participant ON messages
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id = messages.conversation_id
        AND p.user_id = app_user_id()
    )
  );

DROP POLICY IF EXISTS messages_insert_own ON messages;
CREATE POLICY messages_insert_own ON messages
  FOR INSERT
  WITH CHECK (
    sender_id = app_user_id()
    AND EXISTS (
      SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id = messages.conversation_id
        AND p.user_id = app_user_id()
    )
  );

DROP POLICY IF EXISTS messages_update_own ON messages;
CREATE POLICY messages_update_own ON messages
  FOR UPDATE
  USING (sender_id = app_user_id())
  WITH CHECK (sender_id = app_user_id());

DROP POLICY IF EXISTS messages_delete_own ON messages;
CREATE POLICY messages_delete_own ON messages
  FOR DELETE
  USING (sender_id = app_user_id());
