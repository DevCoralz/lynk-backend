-- Extend group/channel settings: reactions toggle + allowed emoji, public groups.

ALTER TABLE channels ADD COLUMN IF NOT EXISTS reactions_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS allowed_reactions TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE group_settings ADD COLUMN IF NOT EXISTS reactions_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE group_settings ADD COLUMN IF NOT EXISTS allowed_reactions TEXT[] NOT NULL DEFAULT '{}';

-- groups.is_public already exists; ensure default for new rows.
ALTER TABLE groups ALTER COLUMN is_public SET DEFAULT false;

GRANT SELECT, INSERT, UPDATE, DELETE ON channels, groups, group_settings TO lynk_app;