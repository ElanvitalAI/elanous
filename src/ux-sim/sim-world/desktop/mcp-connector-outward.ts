import { join } from 'node:path';
import { ensureAdminToken, mintScopedToken, revokeScopedToken } from '../../../auth/token-store.js';
import { handleMcpHttpPost } from '../../../nexus/api/mcp-http.js';
import type { BrowserDriver } from '../../../nexus/worker-registry/browser-drivers.js';
import { createBrowserLedger, parseBrowserWorkerPolicy, routeBrowserTask } from '../../../nexus/worker-registry/browser-providers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type SceneContext = Pick<SimWorldScenarioContext, 'universeRoot'> & {
  recorder: Pick<SimWorldScenarioContext['recorder'], 'event'>;
};

export async function runConnectorScene(ctx: SceneContext): Promise<SimWorldScenarioOutcome> {
  const failures: string[] = [];
  const check = (name: string, pass: boolean) => {
    ctx.recorder.event('mcp-connector.check', { name, pass });
    if (!pass) failures.push(name);
  };

  const tokenStorePaths = { configDir: ctx.universeRoot };
  ensureAdminToken(tokenStorePaths);
  const token = mintScopedToken({ scope: 'mcp-public' }, tokenStorePaths);
  const call = (method: string, params = {}, credential?: string) => handleMcpHttpPost(
    new Request('https://connector.example.test/v1/mcp', {
      method: 'POST',
      headers: credential ? { authorization: `Bearer ${credential}` } : {},
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    { tokenStorePaths },
  );
  check('connector requires a credential', (await call('tools/list')).status === 401);
  const listed = await (await call('tools/list', {}, token)).json() as { result?: { tools: Array<{ name: string }> } };
  const names = listed.result?.tools.map((tool) => tool.name) ?? [];
  check('connector can discover Elanous task tools', names.includes('elanous_task_submit'));
  check('connector does not advertise browser control', !names.includes('browser_act'));
  const refused = await (await call('tools/call', { name: 'browser_act' }, token)).json() as { error?: { code: number } };
  check('connector cannot invoke browser control directly', refused.error?.code === -32601);
  revokeScopedToken(token, tokenStorePaths);
  check('revocation closes the connector', (await call('tools/list', {}, token)).status === 401);

  const policy = parseBrowserWorkerPolicy();
  const cloud = Object.values(policy.providers).find((provider) => provider.runtime === 'cloud')!;
  const local = policy.providers[policy.localOrder[0]!]!;
  const ledger = createBrowserLedger(join(ctx.universeRoot, policy.ledgerDir));
  const now = () => new Date('2026-12-07T00:00:00Z');
  let cloudProbes = 0;
  let localAvailable = true;
  const drivers: Record<string, BrowserDriver> = {
    [local.id]: {
      provider: local.id,
      isolation: local.session,
      probe: async () => localAvailable ? { ok: true } : { ok: false, code: 'unavailable', reason: 'Synthetic local outage' },
      async visit() { throw new Error('This scene exercises browser routing.'); },
    },
    [cloud.id]: {
      provider: cloud.id,
      isolation: cloud.session,
      async probe() { cloudProbes += 1; return { ok: true }; },
      async visit() { throw new Error('This scene exercises browser routing.'); },
    },
  };
  const route = (runId: string, requested?: string, overflowReason?: string) =>
    routeBrowserTask({ policy, drivers, ledger, runId, now, requested, overflowReason, friction: [] });

  const available = await route('local-available');
  check('available local browser wins without contacting the cloud',
    available.kind === 'run' && available.candidates[0] === local.id && available.overflow === null && cloudProbes === 0);
  const direct = await route('direct-cloud', cloud.id);
  check('direct cloud selection requires an overflow reason',
    direct.kind === 'card' && direct.card.reason === 'overflow-reason-required' && cloudProbes === 0);
  localAvailable = false;
  const overflow = await route('local-outage');
  check('local outage uses the external provider through overflow',
    overflow.kind === 'run' && overflow.candidates[0] === cloud.id && overflow.overflow === 'local-unavailable');
  const day = now().toISOString().slice(0, 10);
  ledger.addCloudMinutes(day, policy.dailyMinutesCap);
  const capped = await route('cloud-budget', cloud.id, overflow.kind === 'run' ? overflow.overflow ?? undefined : undefined);
  check('explicit overflow still observes the daily cap', capped.kind === 'card' && capped.card.reason === 'cap-reached');
  return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELN-MCP-CONNECTOR-OUTWARD',
  title: 'Scoped external MCP access and overflow-only cloud browsing',
  run: runConnectorScene,
}];
