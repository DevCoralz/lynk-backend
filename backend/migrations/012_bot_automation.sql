-- Bot automation: trigger -> action flows for bot owners.

ALTER TABLE bots ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS bot_flows (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id        UUID NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
  name          VARCHAR(80) NOT NULL,
  is_enabled    BOOLEAN NOT NULL DEFAULT true,
  trigger_type  VARCHAR(32) NOT NULL
                CHECK (trigger_type IN ('keyword','command','schedule','new_member','status_posted','payment_received','webhook_in')),
  trigger_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_flows_bot_idx ON bot_flows (bot_id);

CREATE TABLE IF NOT EXISTS bot_flow_steps (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id       UUID NOT NULL REFERENCES bot_flows (id) ON DELETE CASCADE,
  position      INT NOT NULL DEFAULT 0,
  action_type   VARCHAR(32) NOT NULL
                CHECK (action_type IN ('send_message','send_media','send_payment','call_webhook','set_variable','delay','branch')),
  action_config JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS bot_flow_steps_flow_idx ON bot_flow_steps (flow_id, position);

CREATE TABLE IF NOT EXISTS bot_variables (
  id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bot_id  UUID NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
  key     VARCHAR(64) NOT NULL,
  value   TEXT,
  scope   VARCHAR(32) NOT NULL DEFAULT 'global'
          CHECK (scope IN ('global','conversation')),
  conversation_id UUID REFERENCES conversations (id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_variables_unique
  ON bot_variables (bot_id, key, scope, COALESCE(conversation_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE IF NOT EXISTS bot_flow_runs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id        UUID NOT NULL REFERENCES bot_flows (id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES conversations (id) ON DELETE SET NULL,
  status         VARCHAR(20) NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','running','succeeded','failed','skipped')),
  started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at    TIMESTAMPTZ,
  error          TEXT
);
CREATE INDEX IF NOT EXISTS bot_flow_runs_flow_idx ON bot_flow_runs (flow_id, started_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON bot_flows, bot_flow_steps, bot_variables, bot_flow_runs TO lynk_app;

ALTER TABLE bot_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_flow_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_variables ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot_flow_runs ENABLE ROW LEVEL SECURITY;

-- Bot flows readable/writable by bot owner (bots RLS already owner-scoped; join via system? Use owner check via bots).
DROP POLICY IF EXISTS bot_flows_owner ON bot_flows;
CREATE POLICY bot_flows_owner ON bot_flows
  FOR ALL
  USING (EXISTS (SELECT 1 FROM bots b WHERE b.id = bot_flows.bot_id AND b.owner_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM bots b WHERE b.id = bot_flows.bot_id AND b.owner_id = app_user_id()));

DROP POLICY IF EXISTS bot_flow_steps_owner ON bot_flow_steps;
CREATE POLICY bot_flow_steps_owner ON bot_flow_steps
  FOR ALL
  USING (EXISTS (SELECT 1 FROM bot_flows f JOIN bots b ON b.id = f.bot_id WHERE f.id = bot_flow_steps.flow_id AND b.owner_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM bot_flows f JOIN bots b ON b.id = f.bot_id WHERE f.id = bot_flow_steps.flow_id AND b.owner_id = app_user_id()));

DROP POLICY IF EXISTS bot_variables_owner ON bot_variables;
CREATE POLICY bot_variables_owner ON bot_variables
  FOR ALL
  USING (EXISTS (SELECT 1 FROM bots b WHERE b.id = bot_variables.bot_id AND b.owner_id = app_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM bots b WHERE b.id = bot_variables.bot_id AND b.owner_id = app_user_id()));

DROP POLICY IF EXISTS bot_flow_runs_read ON bot_flow_runs;
CREATE POLICY bot_flow_runs_read ON bot_flow_runs
  FOR SELECT
  USING (EXISTS (SELECT 1 FROM bot_flows f JOIN bots b ON b.id = f.bot_id WHERE f.id = bot_flow_runs.flow_id AND b.owner_id = app_user_id()));

DROP POLICY IF EXISTS bot_flow_runs_insert ON bot_flow_runs;
CREATE POLICY bot_flow_runs_insert ON bot_flow_runs
  FOR INSERT
  WITH CHECK (true);