-- Webhook delivery bookkeeping.
-- delivery_attempts is bumped once per delivery pass (inline + worker), so the
-- retry worker knows which undelivered updates were queued for a webhook and
-- can stop after a bounded number of passes.
ALTER TABLE bot_updates ADD COLUMN IF NOT EXISTS delivery_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_updates ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;

-- Partial index for the retry scan (undelivered rows only).
CREATE INDEX IF NOT EXISTS bot_updates_undelivered_idx
  ON bot_updates (created_at)
  WHERE delivered_at IS NULL;
