-- View-once media: a message can be flagged view_once; bytes are deleted after one view.

ALTER TABLE messages ADD COLUMN IF NOT EXISTS view_once BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ;

-- TTL for unopened view-once media is enforced by a background job; no schema change needed.