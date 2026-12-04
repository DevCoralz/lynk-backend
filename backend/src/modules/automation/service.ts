import { systemPool } from '../../shared/db/pool.js';
import { badRequest, notFound } from '../../shared/lib/errors.js';
import { getOwnedBot, isValidWebhookUrl } from '../../modules/bots/service.js';

export type FlowStep = {
  id?: string;
  position: number;
  action_type: string;
  action_config: unknown;
};
export type Flow = {
  id: string;
  bot_id: string;
  name: string;
  is_enabled: boolean;
  trigger_type: string;
  trigger_config: unknown;
  steps: { id: string; position: number; action_type: string; action_config: unknown }[];
  created_at: Date;
  updated_at: Date;
};

const TRIGGER_TYPES = [
  'keyword',
  'command',
  'schedule',
  'new_member',
  'status_posted',
  'payment_received',
  'webhook_in',
];
const ACTION_TYPES = [
  'send_message',
  'send_media',
  'send_payment',
  'call_webhook',
  'set_variable',
  'delay',
  'branch',
];
// Only these action types have a working executor in runFlowsForMessage.
// The others are accepted by the DB schema but rejected at create/update time
// until implemented (see §5.3).
const IMPLEMENTED_ACTIONS = new Set(['send_message', 'set_variable', 'delay', 'call_webhook']);

function validTrigger(t: string) {
  return TRIGGER_TYPES.includes(t);
}
function validAction(a: string) {
  return ACTION_TYPES.includes(a) && IMPLEMENTED_ACTIONS.has(a);
}

async function assertBotOwner(ownerId: string, botId: string) {
  await getOwnedBot(ownerId, botId);
}

export async function listFlows(ownerId: string, botId: string): Promise<Flow[]> {
  await assertBotOwner(ownerId, botId);
  const { rows: flows } = await systemPool.query(
    `SELECT id, bot_id, name, is_enabled, trigger_type, trigger_config, created_at, updated_at
     FROM bot_flows WHERE bot_id = $1 ORDER BY created_at ASC`,
    [botId],
  );
  const result: Flow[] = [];
  for (const f of flows) {
    const { rows: steps } = await systemPool.query(
      `SELECT id, position, action_type, action_config FROM bot_flow_steps WHERE flow_id = $1 ORDER BY position ASC`,
      [f.id],
    );
    result.push({ ...f, steps });
  }
  return result;
}

export async function createFlow(
  ownerId: string,
  botId: string,
  input: {
    name: string;
    trigger_type: string;
    trigger_config?: unknown;
    steps?: { action_type: string; action_config?: unknown }[];
    is_enabled?: boolean;
  },
): Promise<Flow> {
  await assertBotOwner(ownerId, botId);
  if (!validTrigger(input.trigger_type)) throw badRequest('Invalid trigger_type');
  if (!input.name || input.name.length < 1) throw badRequest('name is required');

  const client = await systemPool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO bot_flows (bot_id, name, is_enabled, trigger_type, trigger_config)
       VALUES ($1,$2,$3,$4,$5) RETURNING id, bot_id, name, is_enabled, trigger_type, trigger_config, created_at, updated_at`,
      [
        botId,
        input.name,
        input.is_enabled ?? true,
        input.trigger_type,
        JSON.stringify(input.trigger_config ?? {}),
      ],
    );
    const flow = rows[0];
    const steps: Flow['steps'] = [];
    const stepsInput = input.steps ?? [];
    for (let i = 0; i < stepsInput.length; i++) {
      const s = stepsInput[i]!;
      if (!validAction(s.action_type)) throw badRequest('Invalid action_type');
      const { rows: sr } = await client.query(
        `INSERT INTO bot_flow_steps (flow_id, position, action_type, action_config)
         VALUES ($1,$2,$3,$4) RETURNING id, position, action_type, action_config`,
        [flow.id, i, s.action_type, JSON.stringify(s.action_config ?? {})],
      );
      steps.push(sr[0]);
    }
    await client.query('COMMIT');
    return { ...flow, steps };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export async function getFlow(ownerId: string, botId: string, flowId: string): Promise<Flow> {
  await assertBotOwner(ownerId, botId);
  const { rows } = await systemPool.query(
    `SELECT id, bot_id, name, is_enabled, trigger_type, trigger_config, created_at, updated_at
     FROM bot_flows WHERE id = $1 AND bot_id = $2`,
    [flowId, botId],
  );
  if (!rows[0]) throw notFound('Flow not found');
  const { rows: steps } = await systemPool.query(
    `SELECT id, position, action_type, action_config FROM bot_flow_steps WHERE flow_id = $1 ORDER BY position ASC`,
    [flowId],
  );
  return { ...rows[0], steps };
}

export async function updateFlow(
  ownerId: string,
  botId: string,
  flowId: string,
  input: {
    name?: string;
    is_enabled?: boolean;
    trigger_type?: string;
    trigger_config?: unknown;
    steps?: { action_type: string; action_config?: unknown }[];
  },
): Promise<Flow> {
  await assertBotOwner(ownerId, botId);
  await getFlow(ownerId, botId, flowId);
  if (input.trigger_type && !validTrigger(input.trigger_type))
    throw badRequest('Invalid trigger_type');

  const client = await systemPool.connect();
  try {
    await client.query('BEGIN');
    const sets: string[] = ['updated_at = now()'];
    const vals: unknown[] = [flowId];
    const add = (col: string, v: unknown) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    };
    if (input.name !== undefined) add('name', input.name);
    if (input.is_enabled !== undefined) add('is_enabled', input.is_enabled);
    if (input.trigger_type !== undefined) add('trigger_type', input.trigger_type);
    if (input.trigger_config !== undefined)
      add('trigger_config', JSON.stringify(input.trigger_config));
    await client.query(`UPDATE bot_flows SET ${sets.join(', ')} WHERE id = $1`, vals);

    if (input.steps !== undefined) {
      await client.query('DELETE FROM bot_flow_steps WHERE flow_id = $1', [flowId]);
      for (let i = 0; i < input.steps.length; i++) {
        const s = input.steps[i]!;
        if (!validAction(s.action_type)) throw badRequest('Invalid action_type');
        await client.query(
          `INSERT INTO bot_flow_steps (flow_id, position, action_type, action_config) VALUES ($1,$2,$3,$4)`,
          [flowId, i, s.action_type, JSON.stringify(s.action_config ?? {})],
        );
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
  return getFlow(ownerId, botId, flowId);
}

export async function deleteFlow(ownerId: string, botId: string, flowId: string): Promise<void> {
  await assertBotOwner(ownerId, botId);
  const { rowCount } = await systemPool.query(
    'DELETE FROM bot_flows WHERE id = $1 AND bot_id = $2',
    [flowId, botId],
  );
  if (!rowCount) throw notFound('Flow not found');
}

export async function testFlow(
  ownerId: string,
  botId: string,
  flowId: string,
  sample: unknown,
): Promise<{ would_fire: boolean; steps: unknown[] }> {
  const flow = await getFlow(ownerId, botId, flowId);
  const wouldFire = evaluateTrigger(flow, sample);
  return { would_fire: wouldFire, steps: flow.steps };
}

export async function listRuns(ownerId: string, botId: string, flowId: string): Promise<unknown[]> {
  await assertBotOwner(ownerId, botId);
  const { rows } = await systemPool.query(
    `SELECT r.* FROM bot_flow_runs r JOIN bot_flows f ON f.id = r.flow_id
     WHERE f.id = $1 AND f.bot_id = $2 ORDER BY r.started_at DESC LIMIT 100`,
    [flowId, botId],
  );
  return rows;
}

export async function listVariables(ownerId: string, botId: string): Promise<unknown[]> {
  await assertBotOwner(ownerId, botId);
  const { rows } = await systemPool.query(
    'SELECT key, value, scope FROM bot_variables WHERE bot_id = $1',
    [botId],
  );
  return rows;
}

export async function setVariable(
  ownerId: string,
  botId: string,
  key: string,
  value: string,
  conversationId?: string | null,
): Promise<void> {
  await assertBotOwner(ownerId, botId);
  const scope = conversationId ? 'conversation' : 'global';
  const conv = conversationId ?? null;
  await systemPool.query(
    `DELETE FROM bot_variables WHERE bot_id = $1 AND key = $2 AND scope = $3 AND conversation_id IS NOT DISTINCT FROM $4`,
    [botId, key, scope, conv],
  );
  await systemPool.query(
    `INSERT INTO bot_variables (bot_id, key, value, scope, conversation_id) VALUES ($1,$2,$3,$4,$5)`,
    [botId, key, value, scope, conv],
  );
}

export async function deleteVariable(ownerId: string, botId: string, key: string): Promise<void> {
  await assertBotOwner(ownerId, botId);
  await systemPool.query('DELETE FROM bot_variables WHERE bot_id = $1 AND key = $2', [botId, key]);
}

// Public bot directory (optional). Returns bots marked published.
export async function discoverBots(q?: string): Promise<unknown[]> {
  const { rows } = await systemPool.query(
    `SELECT b.id, b.username, b.name, b.description FROM bots b
     WHERE b.is_published = true
       ${q ? 'AND (lower(b.name) LIKE $1 OR lower(b.username) LIKE $1)' : ''}
     ORDER BY b.created_at DESC LIMIT 50`,
    q ? [`%${q.toLowerCase()}%`] : [],
  );
  return rows;
}

export async function publishBot(ownerId: string, botId: string): Promise<void> {
  await assertBotOwner(ownerId, botId);
  // mark published
  await systemPool
    .query('UPDATE bots SET is_published = true WHERE id = $1', [botId])
    .catch(() => undefined);
}

function extractText(sample: unknown): string {
  if (sample == null) return '';
  if (typeof sample === 'string') return sample;
  if (typeof sample === 'object') {
    const o = sample as any;
    if (typeof o.text === 'string') return o.text;
    if (o.message && typeof o.message === 'object' && typeof o.message.text === 'string')
      return o.message.text;
    if (typeof o.body === 'string') return o.body;
    if (typeof o.content === 'string') return o.content;
  }
  return '';
}

export function evaluateTrigger(
  flow: { is_enabled: boolean; trigger_type: string; trigger_config: unknown },
  sample: unknown,
): boolean {
  if (!flow.is_enabled) return false;
  const cfg = (flow.trigger_config ?? {}) as any;
  const text = extractText(sample);
  const lower = text.toLowerCase();
  switch (flow.trigger_type) {
    case 'command': {
      const cmd = String(cfg.command ?? cfg.cmd ?? cfg.name ?? '')
        .toLowerCase()
        .replace(/^\//, '');
      if (!cmd) return false;
      return lower.startsWith('/' + cmd) || lower === cmd || lower.startsWith(cmd + ' ');
    }
    case 'keyword': {
      const kw = cfg.keyword ?? cfg.keywords ?? cfg.pattern ?? cfg.phrase;
      const list = Array.isArray(kw) ? kw : typeof kw === 'string' ? kw.split(',') : [];
      if (list.length === 0) return true;
      return list.some((k) => lower.includes(String(k).toLowerCase().trim()));
    }
    default:
      // Only 'command' and 'keyword' are actually wired up (runFlowsForMessage is
      // invoked per incoming message). Unknown trigger types must NOT fire on
      // every message; report them as non-matching until dedicated invocation
      // paths exist (schedule, new_member, status_posted, payment_received,
      // webhook_in).
      return false;
  }
}

export async function runFlowsForMessage(
  botId: string,
  conversationId: string,
  message: { text?: string | null; id?: string },
): Promise<void> {
  const { rows: botRows } = await systemPool.query(
    'SELECT id, user_id, owner_id FROM bots WHERE id = $1',
    [botId],
  );
  const bot = botRows[0] as { id: string; user_id: string; owner_id: string } | undefined;
  if (!bot) return;

  const { rows: flows } = await systemPool.query(
    'SELECT id, bot_id, name, is_enabled, trigger_type, trigger_config FROM bot_flows WHERE bot_id = $1 AND is_enabled = true',
    [botId],
  );

  for (const f of flows) {
    const { rows: steps } = await systemPool.query(
      'SELECT id, position, action_type, action_config FROM bot_flow_steps WHERE flow_id = $1 ORDER BY position ASC',
      [f.id],
    );
    const flow = {
      is_enabled: f.is_enabled,
      trigger_type: f.trigger_type,
      trigger_config: f.trigger_config,
    };
    if (!evaluateTrigger(flow, { text: message.text ?? '' })) continue;

    const { rows: runRows } = await systemPool.query(
      `INSERT INTO bot_flow_runs (flow_id, conversation_id, status) VALUES ($1,$2,'running') RETURNING id`,
      [f.id, conversationId],
    );
    const runId = runRows[0].id;
    let status = 'succeeded';
    let error: string | null = null;
    try {
      for (const step of steps) {
        const cfg = (step.action_config ?? {}) as any;
        switch (step.action_type) {
          case 'send_message': {
            const text = String(cfg.text ?? cfg.message ?? '');
            const mod = await import('../conversations/service.js');
            await mod.sendMessage(bot.user_id, conversationId, text);
            break;
          }
          case 'set_variable': {
            if (cfg.key) {
              await setVariable(
                bot.owner_id,
                botId,
                String(cfg.key),
                String(cfg.value ?? ''),
                cfg.scope === 'conversation' ? conversationId : null,
              );
            }
            break;
          }
          case 'delay': {
            const ms = Number(cfg.ms ?? cfg.delay_ms ?? (cfg.seconds ? cfg.seconds * 1000 : 0));
            if (Number.isFinite(ms) && ms > 0 && ms <= 5000) {
              await new Promise((resolve) => setTimeout(resolve, ms));
            }
            break;
          }
          case 'call_webhook': {
            if (cfg.url) {
              const url = String(cfg.url);
              // Reuse the same SSRF-safe validation as bot webhooks.
              if (!(await isValidWebhookUrl(url))) {
                throw new Error('Unsafe or invalid webhook URL');
              }
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 10_000);
              try {
                await fetch(url, {
                  method: cfg.method ?? 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify(cfg.body ?? {}),
                  signal: controller.signal,
                });
              } finally {
                clearTimeout(timer);
              }
            }
            break;
          }
          default:
            throw new Error(`Unsupported action_type: ${step.action_type}`);
        }
      }
    } catch (e) {
      status = 'failed';
      error = e instanceof Error ? e.message : String(e);
    }
    await systemPool.query(
      `UPDATE bot_flow_runs SET status=$2, finished_at=now(), error=$3 WHERE id=$1`,
      [runId, status, error],
    );
  }
}
