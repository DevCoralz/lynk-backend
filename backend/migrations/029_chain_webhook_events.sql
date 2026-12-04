-- Chain webhook idempotency (migration 029).
--
-- One row per chain transaction that has been credited to a wallet. The unique
-- index is the concurrency control: a deposit delivery claims its tx_hash with
-- an INSERT ... ON CONFLICT DO NOTHING inside the same transaction that moves
-- the balance, so two concurrent deliveries of the same webhook cannot both
-- credit it.
--
-- Internal bookkeeping only: the API reaches it through the owner pool
-- (systemPool), so it gets no RLS policy and no grant to lynk_app.
CREATE TABLE IF NOT EXISTS chain_webhook_events (
  id         BIGSERIAL PRIMARY KEY,
  chain      VARCHAR(20) NOT NULL,
  tx_hash    VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS chain_webhook_events_chain_tx_unique
  ON chain_webhook_events (chain, tx_hash);
