-- Row Level Security: second layer of protection behind the JWT middleware.
--
-- The API never touches these tables as their owner for user-scoped work; it
-- connects as `lynk_app`, which is NOT the owner and is therefore subject to
-- these policies. The owner connection is reserved for pre-authentication
-- lookups (login, refresh, reset) where no user id exists yet.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lynk_app') THEN
    -- NOLOGIN by default; scripts/local-db-setup.sql enables login for dev.
    CREATE ROLE lynk_app NOLOGIN;
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO lynk_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON users, refresh_tokens, email_verifications, password_resets
  TO lynk_app;

ALTER TABLE users               ENABLE ROW LEVEL SECURITY;
ALTER TABLE refresh_tokens      ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets     ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------- users
DROP POLICY IF EXISTS users_select_own ON users;
CREATE POLICY users_select_own ON users
  FOR SELECT
  USING (id = nullif(current_setting('app.user_id', true), '')::uuid);

DROP POLICY IF EXISTS users_insert_self ON users;
CREATE POLICY users_insert_self ON users
  FOR INSERT
  WITH CHECK (id = nullif(current_setting('app.user_id', true), '')::uuid);

DROP POLICY IF EXISTS users_update_own ON users;
CREATE POLICY users_update_own ON users
  FOR UPDATE
  USING (id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.user_id', true), '')::uuid);

DROP POLICY IF EXISTS users_delete_own ON users;
CREATE POLICY users_delete_own ON users
  FOR DELETE
  USING (id = nullif(current_setting('app.user_id', true), '')::uuid);

-- --------------------------------------------------------- child tables
-- One policy block per table: a user only ever sees their own rows.

DROP POLICY IF EXISTS refresh_tokens_own ON refresh_tokens;
CREATE POLICY refresh_tokens_own ON refresh_tokens
  FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DROP POLICY IF EXISTS email_verifications_own ON email_verifications;
CREATE POLICY email_verifications_own ON email_verifications
  FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);

DROP POLICY IF EXISTS password_resets_own ON password_resets;
CREATE POLICY password_resets_own ON password_resets
  FOR ALL
  USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
