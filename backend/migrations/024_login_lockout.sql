-- Per-account login lockout: track consecutive failed password attempts and
-- a temporary lock expiry, mirroring the wallet PIN lockout policy.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;