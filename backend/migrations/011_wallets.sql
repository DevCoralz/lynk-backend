-- Crypto wallets (custodial). Private keys are stored envelope-encrypted by the
-- application; this migration only defines storage. The application never
-- stores plaintext keys.

CREATE TABLE IF NOT EXISTS wallets (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  chain                VARCHAR(20) NOT NULL,
  address              VARCHAR(128) NOT NULL,
  encrypted_private_key TEXT NOT NULL,
  derivation_path      VARCHAR(128),
  label                VARCHAR(64),
  is_primary           BOOLEAN NOT NULL DEFAULT false,
  is_frozen            BOOLEAN NOT NULL DEFAULT false,
  frozen_reason        VARCHAR(256),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallets_user_idx ON wallets (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS wallets_address_unique ON wallets (chain, address);

CREATE TABLE IF NOT EXISTS wallet_balances (
  wallet_id     UUID NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
  asset_symbol  VARCHAR(16) NOT NULL,
  balance       NUMERIC(38, 18) NOT NULL DEFAULT 0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet_id, asset_symbol)
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id             UUID NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
  direction             VARCHAR(10) NOT NULL CHECK (direction IN ('in','out')),
  counterparty_address  VARCHAR(128),
  counterparty_user_id  UUID REFERENCES users (id) ON DELETE SET NULL,
  asset_symbol          VARCHAR(16) NOT NULL,
  amount                NUMERIC(38, 18) NOT NULL CHECK (amount > 0),
  chain_tx_hash         VARCHAR(128),
  status                VARCHAR(20) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','confirmed','failed','reversed')),
  fee                   NUMERIC(38, 18) NOT NULL DEFAULT 0,
  idempotency_key       VARCHAR(128),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at          TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS wallet_tx_wallet_idx ON wallet_transactions (wallet_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_tx_idempotency_unique
  ON wallet_transactions (wallet_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_messages (
  message_id            UUID NOT NULL,
  wallet_transaction_id UUID NOT NULL REFERENCES wallet_transactions (id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, wallet_transaction_id)
);

CREATE TABLE IF NOT EXISTS wallet_pins (
  user_id         UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  pin_hash        VARCHAR(255) NOT NULL,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until    TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wallet_audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor_user_id UUID,
  action      VARCHAR(64) NOT NULL,
  target_type VARCHAR(32),
  target_id   UUID,
  detail      JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON wallets, wallet_balances, wallet_transactions,
  payment_messages, wallet_pins, wallet_audit_log TO lynk_app;
GRANT USAGE, SELECT ON SEQUENCE wallet_audit_log_id_seq TO lynk_app;

ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_audit_log ENABLE ROW LEVEL SECURITY;

-- Wallets owned by the user.
DROP POLICY IF EXISTS wallets_owner ON wallets;
CREATE POLICY wallets_owner ON wallets
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

DROP POLICY IF EXISTS wallet_balances_owner ON wallet_balances;
CREATE POLICY wallet_balances_owner ON wallet_balances
  FOR ALL
  USING (EXISTS (SELECT 1 FROM wallets w WHERE w.id = wallet_balances.wallet_id AND w.user_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM wallets w WHERE w.id = wallet_balances.wallet_id AND w.user_id = app_user_id()));

DROP POLICY IF EXISTS wallet_tx_owner ON wallet_transactions;
CREATE POLICY wallet_tx_owner ON wallet_transactions
  FOR ALL
  USING (EXISTS (SELECT 1 FROM wallets w WHERE w.id = wallet_transactions.wallet_id AND w.user_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM wallets w WHERE w.id = wallet_transactions.wallet_id AND w.user_id = app_user_id()));

DROP POLICY IF EXISTS payment_messages_owner ON payment_messages;
CREATE POLICY payment_messages_owner ON payment_messages
  FOR ALL
  USING (EXISTS (
    SELECT 1 FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id
    WHERE t.id = payment_messages.wallet_transaction_id AND w.user_id = app_user_id()
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id
    WHERE t.id = payment_messages.wallet_transaction_id AND w.user_id = app_user_id()
  ));

DROP POLICY IF EXISTS wallet_pins_own ON wallet_pins;
CREATE POLICY wallet_pins_own ON wallet_pins
  FOR ALL
  USING (user_id = app_user_id())
  WITH CHECK (user_id = app_user_id());

-- Audit log: app can insert; reads via admin role bypass? Keep RLS allow insert only.
DROP POLICY IF EXISTS wallet_audit_insert ON wallet_audit_log;
CREATE POLICY wallet_audit_insert ON wallet_audit_log
  FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS wallet_audit_read ON wallet_audit_log;
CREATE POLICY wallet_audit_read ON wallet_audit_log
  FOR SELECT
  USING (false);