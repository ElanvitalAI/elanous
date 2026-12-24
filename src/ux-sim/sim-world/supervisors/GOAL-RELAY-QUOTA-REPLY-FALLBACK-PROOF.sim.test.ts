import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { livePacing, livePayerCurve, recordRelayQuota, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { resolveDefaultProvider } from '../../../llm.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { relayBodyEnv } from '../../../llm/brain-relay/body-door.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { liveRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import { implementAbortClass } from '../../../self-implement/implement-budget.js';

test('RELAY-QUOTA-REPLY-FALLBACK · split ACP notice, sticky repair brain and shared payer reset', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-quota-'));
  const { ELANOUS_STATE_DIR, ELANOUS_STATE_DIR_SOURCE, LLM_ACCOUNT_POLICY_PACK, ELANOUS_LLM_MODE } = process.env;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  process.env.LLM_ACCOUNT_POLICY_PACK = resolve('graphs/policies/llm');
  const profile = { ...ACP_LLM_BACKENDS.agy, spec: async () => ({
    id: 'fake-acp-llm', label: 'synthetic ACP', command: process.execPath,
    args: [resolve('test/fixtures/fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp' as const,
  }) };
  const pool = new AcpLlmPool(profile, { cwd: root, policy: defaultPoolPolicy(), readRssMb: async () => 0 });
  try {
    const upstream = makeAcpLlmProvider('agy', { pool, installed: () => true });
    const policy = { ...liveRelayPolicy().policy, order: ['agy', 'spare'] };
    policy.backends = { ...policy.backends, spare: { ...policy.backends.agy!, id: 'spare', payer: 'spare' } };
    const pin = relayBodyEnv({ policy, kind: 'spot-capsule', onHq: false, hasToken: true,
      url: 'http://localhost', priorModel: 'fixture/repair' }).env;
    expect(pin.ELANOUS_LLM_MODEL).toBe('hq:agy');
    delete process.env.ELANOUS_LLM_MODE;
    expect(resolveDefaultProvider(pin.ELANOUS_LLM_MODEL).name).toBe('test-fake-llm');
    process.env.ELANOUS_LLM_MODE = 'fake';
    expect(resolveDefaultProvider(pin.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL).name).toBe('test-fake-llm');

    let time = Date.now();
    const reset = time + 177 * 60_000; // observed 2h57m
    const now = () => time;
    const audit: RelayAuditRow[] = [];
    const admission = new RelayAdmission(policy, { now, reportQuota: recordRelayQuota });
    const models: string[] = [];
    const fallback: LLMProvider = {
      name: 'fixture', defaultModel: 'repair', available: () => true, async *chat() {},
      async *streamChat(_messages, opts) {
        models.push(opts!.model!);
        yield { type: 'tool_call', id: 'inspect', name: 'RunShell', args: { command: 'git status' } };
      },
    };
    const relay = makeBrainRelayHandler({ policy: () => policy, admission, now, token: () => 'fixture',
      tailnetPeer: () => '127.0.0.1', refOf: backend => ({ ref: backend, provider: backend }),
      // the brain door's answer stands in: the relay moves a turn only where it says
      next: tried => { const id = policy.order.find(x => !tried.some(y => y.id === x)); return id ? { id, why: 'door order' } : null; },
      provider: ref => ref === 'agy' ? upstream : fallback, endSession: () => 0, record: row => audit.push(row) });
    const body = (id: string, hasFallback = true) => makeHqRelayProvider('agy', {
      url: () => pin.ELANOUS_BRAIN_RELAY_URL, token: () => 'fixture', capsuleBase: () => id, log: () => {},
      fetch: (async (url, init) => relay.handle(new Request(url, init))) as typeof fetch,
      fallback: async () => hasFallback ? { provider: fallback, model: pin.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL! } : null,
      mayPay: () => true, // the fixture is not a paid external provider
    });
    async function turn(client: LLMProvider, content: string) {
      const events: LLMStreamEvent[] = [];
      for await (const event of client.streamChat!([{ role: 'user', content }])) events.push(event);
      return events;
    }

    const first = body('first');
    const tool = [{ type: 'tool_call', name: 'RunShell' }];
    expect(await turn(first, 'Repair open PR MARK:quota-reply')).toMatchObject(tool);
    expect(audit).toMatchObject([{ backend: 'agy', outcome: 'error', code: 'quota' }]);
    expect(await turn(first, 'Check PR state')).toMatchObject(tool);
    expect(models).toEqual(['fixture/repair', 'fixture/repair']);
    expect(audit).toHaveLength(1);

    time = reset - 1;
    expect(livePacing(time)?.factors[policy.backends.agy!.payer]).toBe(0);
    // A reset belongs to this model's pool, not every pool of the parent subscription.
    expect(livePayerCurve(policy.backends.agy!.payer, time)).toBe(0);
    expect(livePayerCurve('agy', time)).toBeGreaterThan(0); // source: #49914 · one pool's reset leaves its sibling routable.
    await turn(body('second'), 'Check closed PR');
    expect(audit.at(-1)?.backend).toBe('spare');
    time = reset;
    expect(livePayerCurve('agy', time)).toBe(1);
    expect(admission.check('agy')).toBeNull();
    expect(await turn(first, 'Continue')).toMatchObject(tool);
    expect(audit).toHaveLength(2);
    const failure = await turn(body('third', false), 'Repair MARK:quota-reply').catch(String);
    expect(failure).toContain('brain-call-failed (quota)');
    expect(implementAbortClass(String(failure))).toBe('brain-call-failed');
  } finally {
    await pool.dispose();
    for (const [key, value] of Object.entries({ ELANOUS_STATE_DIR, ELANOUS_STATE_DIR_SOURCE, LLM_ACCOUNT_POLICY_PACK, ELANOUS_LLM_MODE })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    resetLivePacing();
    rmSync(root, { recursive: true, force: true });
  }
});
