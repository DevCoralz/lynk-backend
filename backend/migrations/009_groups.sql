-- Groups: metadata attached to a conversation of type 'group'.

CREATE TABLE IF NOT EXISTS groups (
  conversation_id UUID PRIMARY KEY REFERENCES conversations (id) ON DELETE CASCADE,
  name            VARCHAR(64) NOT NULL,
  description     VARCHAR(512),
  avatar_url      VARCHAR(2048),
  owner_id        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  is_public       BOOLEAN NOT NULL DEFAULT false,
  invite_link     VARCHAR(128),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS group_settings (
  conversation_id   UUID PRIMARY KEY REFERENCES conversations (id) ON DELETE CASCADE,
  who_can_send      VARCHAR(20) NOT NULL DEFAULT 'all'
                    CHECK (who_can_send IN ('all','admins')),
  who_can_add       VARCHAR(20) NOT NULL DEFAULT 'admins'
                    CHECK (who_can_add IN ('all','admins')),
  who_can_edit_info VARCHAR(20) NOT NULL DEFAULT 'admins'
                    CHECK (who_can_edit_info IN ('all','admins')),
  slow_mode_seconds INT NOT NULL DEFAULT 0,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON groups, group_settings TO lynk_app;

ALTER TABLE groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE group_settings ENABLE ROW LEVEL SECURITY;

-- Members (participants) can read group metadata.
DROP POLICY IF EXISTS groups_member_read ON groups;
CREATE POLICY groups_member_read ON groups
  FOR SELECT USING (EXISTS (
    SELECT 1 FROM conversation_participants p
    WHERE p.conversation_id = groups.conversation_id AND p.user_id = app_user_id()
  ));

DROP POLICY IF EXISTS groups_owner_write ON groups;
CREATE POLICY groups_owner_write ON groups
  FOR ALL
  USING (owner_id = app_user_id())
  WITH CHECK (owner_id = app_user_id());

DROP POLICY IF EXISTS group_settings_member_read ON group_settings;
CREATE POLICY group_settings_member_read ON group_settings
  FOR SELECT USING (EXISTS (
    SELECT 1 FROM conversation_participants p
    WHERE p.conversation_id = group_settings.conversation_id AND p.user_id = app_user_id()
  ));

DROP POLICY IF EXISTS group_settings_admin_write ON group_settings;
CREATE POLICY group_settings_admin_write ON group_settings
  FOR ALL
  USING (EXISTS (
    SELECT 1 FROM conversation_participants p
    WHERE p.conversation_id = group_settings.conversation_id
      AND p.user_id = app_user_id()
      AND p.role IN ('owner','admin')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM conversation_participants p
    WHERE p.conversation_id = group_settings.conversation_id
      AND p.user_id = app_user_id()
      AND p.role IN ('owner','admin')
  ));