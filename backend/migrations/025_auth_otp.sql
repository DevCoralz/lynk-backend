-- Unified OTP-based auth: email or phone identifier, optional password.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(32);
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_unique ON users (phone) WHERE phone IS NOT NULL;

CREATE TABLE IF NOT EXISTS auth_challenges (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier_type VARCHAR(10) NOT NULL CHECK (identifier_type IN ('email', 'phone')),
  identifier      VARCHAR(320) NOT NULL,
  code            VARCHAR(64) NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  is_used         BOOLEAN NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_challenges_identifier_idx
  ON auth_challenges (identifier_type, identifier);

CREATE TABLE IF NOT EXISTS auth_tickets (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier_type VARCHAR(10) NOT NULL CHECK (identifier_type IN ('email', 'phone')),
  identifier      VARCHAR(320) NOT NULL,
  user_id         UUID REFERENCES users (id) ON DELETE CASCADE,
  purpose         VARCHAR(20) NOT NULL CHECK (purpose IN ('login', 'signup')),
  expires_at      TIMESTAMPTZ NOT NULL,
  is_used         BOOLEAN NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_tickets_id_idx ON auth_tickets (id);