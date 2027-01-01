// FLEET-CHILD-RELAY-PIN-LOST (0.4.12 · P0) — the HQ relay pin a fleet batch was placed with reaches its capsule children whole.
// 🔗 내부 문서 `WORKER-UNIFY` §20 (HQ-ACP-RELAY) · mix.yaml hq_relay.bodies · graphs/policies/elan-workdir.yaml env.keep.
//
// 12-11 spot: the conductor launched `eln fleet batch` with hq:<backend> ⊕ ELANOUS_BRAIN_RELAY_URL ⊕ the fallback, the batch's brain
// check walked the supply ladder (→ terra = codex) and the capsule child overwrote the pin with that receipt: the child's brain door
// logged `relayed:false · HQ identity unknown — own brain` and ELANOUS_LLM_PROVIDER=openai-codex.
//
// Scenes (test universe · synthetic events · no network): the spot-shaped batch keeps the pin as its receipt → the capsule child env
// carries hq:<backend> ⊕ URL ⊕ fallback → the child's first brain turn is relayed (relayed:true) → a relay cut ends the turn on the
// fallback brain · a permanent host with no pin keeps the ladder receipt and the two brain names only (as before).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { brainReceiptFor, loadSupplyContract, type BrainSupplyPort } from '../kit/brain-supply/index.js';
import { inheritedRelayPin, liveInheritedRelayPin, liveRelayBodyEnv, type BodyDoorPorts } from '../llm/brain-relay/body-door.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../llm/brain-relay/client.js';
import { loadRelayPolicy, RELAY_OFF, type RelayPolicy } from '../llm/brain-relay/policy.js';
import type { LLMProvider, LLMStreamEvent } from '../llm.js';
import { createChildHarnessFleetDriver } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy } from './fleet.js';

const ROOT = resolve(import.meta.dir, '../..');
const policy: RelayPolicy = loadRelayPolicy(join(ROOT, 'graphs/policies/llm/mix.yaml')).policy;
const backend = policy.order.find((id) => policy.backends[id]?.enabled)!;
const RELAY_URL = 'http://relay.test:7841';
const FALLBACK = 'fallback/model-x';
/** the env the conductor's relayPin writes for a spot batch (graph-nodes.ts relayPin) */
const PIN_ENV = { ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: `hq:${backend}`, ELANOUS_BRAIN_RELAY_URL: RELAY_URL, ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: FALLBACK };
const KINDS = ['spot-capsule', 'fleet-capsule'];
const contract = loadSupplyContract();

/** a supply port whose ladder would answer with the local codex brain (what a spot's ladder fell to on 12-11) */
function ladderPort(): BrainSupplyPort & { pings: string[] } {
  const pings: string[] = [];
  return {
    pings,
    resolve: (name) => ({ name, model: name === 'terra' ? 'gpt-codex-test' : `agy:${name}`, ...(name === 'terra' ? { provider: 'openai-codex' } : {}), billing: 'subscription' }),
    seed: (b) => ({ ELANOUS_LLM_MODEL: b.model, ...(b.provider ? { ELANOUS_LLM_PROVIDER: b.provider } : {}) }),
    ping: async (b) => { pings.push(b.model); return b.provider === 'openai-codex' ? { ok: true, toolCalls: 1 } : { ok: false, toolCalls: 0, reason: 'agy not installed here' }; },
    now: () => Date.parse('2026-12-11T02:15:00Z'),
  };
}

/** the capsule child's start env as the fleet child-harness driver builds it (no real child process) */
async function childEnvFor(brainEnv: Record<string, string>): Promise<Record<string, string>> {
  const repo = mkdtempSync(join(tmpdir(), 'child-relay-pin-'));
  const seen: Record<string, string>[] = [];
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? '0123456789abcdef0123456789abcdef01234567\n' : '',
      start: (_argv, _cwd, env) => {
        seen.push({ ...env });
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const base = loadWorkerFleetPolicy();
    await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo, brainEnv, brainReceipt: 'brain-x' } }, base.drivers['child-harness']!, () => {}, base);
    return seen[0]!;
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

/** the parent process env the batch runs under on the spot: the relay names are NOT in it (12-11 — the child lost them) ·
 *  cleared before each scene and restored after it (afterEach) */
const RELAY_NAMES = ['ELANOUS_LLM_MODEL', 'ELANOUS_LLM_PROVIDER', 'ELANOUS_BRAIN_RELAY_URL', 'ELANOUS_BRAIN_RELAY_FALLBACK_MODEL'];
const savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const n of RELAY_NAMES) { savedEnv[n] = process.env[n]; delete process.env[n]; }
});
afterEach(() => {
  for (const n of RELAY_NAMES) { if (savedEnv[n] === undefined) delete process.env[n]; else process.env[n] = savedEnv[n]; }
});
const withoutRelayEnv = <T>(fn: () => Promise<T>): Promise<T> => fn();

const childPorts = (env: Record<string, string>, hasToken = true): BodyDoorPorts => ({
  policy: () => policy,
  // a spot capsule's test universe carries no world facts (body-door «HQ identity unknown»)
  placement: () => ({ onHq: null, why: 'HQ identity unknown (no hq row in the world facts)' }),
  env, advertisedUrl: () => null, hasToken: () => hasToken,
});

afterEach(() => _resetRelayClientForTest());

describe('FLEET-CHILD-RELAY-PIN-LOST — spot batch with an inherited HQ relay pin', () => {
  test('policy precondition: hq_relay is on and a spot capsule body relays off HQ', () => {
    expect(policy.enabled).toBe(true);
    expect(policy.bodies['spot-capsule']).not.toBe('off');
  });

  test('C1 brain check keeps the pin as the receipt — the ladder (codex) is never pinged', async () => {
    const pin = liveInheritedRelayPin(KINDS, { policy: () => policy, env: PIN_ENV, hasToken: () => true });
    expect(pin.env).toEqual(PIN_ENV);
    const port = ladderPort();
    const r = await brainReceiptFor({ who: 'fleet-batch@spot#1', what: 'g1', shape: 'code', how_many: 1 }, contract, port,
      pin.env ? { env: pin.env, backend: (pin as { backend: string }).backend, why: pin.why } : null);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(port.pings).toEqual([]);
    expect(r.receipt.env).toEqual(PIN_ENV);
    expect(r.receipt.brain.model).toBe(`hq:${backend}`);
    expect(r.receipt.attempts[0]!.reason).toContain('inherited HQ relay pin');
  });

  test('C1 the capsule child env carries hq:<backend> ⊕ relay URL ⊕ fallback (parent env has none of them)', async () => {
    const env = await withoutRelayEnv(() => childEnvFor(PIN_ENV));
    expect(env.ELANOUS_LLM_MODEL).toBe(`hq:${backend}`);
    expect(env.ELANOUS_BRAIN_RELAY_URL).toBe(RELAY_URL);
    expect(env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL).toBe(FALLBACK);
    expect(env.ELANOUS_LLM_PROVIDER).toBe('openrouter');
    expect(env.ELANOUS_LLM_PROVIDER).not.toBe('openai-codex');
  });

  test('C2 the child\'s brain door relays (relayed:true) with the launcher\'s fallback, not its config codex model', async () => {
    const env = await withoutRelayEnv(() => childEnvFor(PIN_ENV));
    const door = liveRelayBodyEnv('self-implement', 'gpt-codex-test', childPorts(env));
    expect(door).toEqual({ ELANOUS_LLM_MODEL: `hq:${backend}`, ELANOUS_BRAIN_RELAY_URL: RELAY_URL, ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: FALLBACK });
  });

  test('U1 first brain turn goes through the relay; a relay cut ends the turn on the fallback brain', async () => {
    const env = await withoutRelayEnv(() => childEnvFor(PIN_ENV));
    const fallbackCalls: string[] = [];
    const fallbackProvider: LLMProvider = {
      name: 'fallback-test', defaultModel: FALLBACK, available: () => true,
      async *chat() { yield 'fb'; },
      async *streamChat(_m, o) { fallbackCalls.push(String(o?.model)); yield { type: 'text', delta: 'from fallback' } as LLMStreamEvent; },
    } as LLMProvider;
    const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
    let up = true;
    let mayPay = false;
    const relay = makeHqRelayProvider(backend, {
      url: () => env.ELANOUS_BRAIN_RELAY_URL, token: () => 'tok-test', capsuleBase: () => 'cap-test', turnTimeoutMs: () => 5_000, restartWaitMs: 0,
      mayPay: () => mayPay,
      fallback: async () => env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL ? { provider: fallbackProvider, model: env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL } : null,
      log: (event, data) => logs.push({ event, data }),
      fetch: (async () => {
        if (!up) throw new Error('connect ECONNREFUSED');
        const body = [JSON.stringify({ admitted: { ref: `hq:${backend}`, waitedMs: 0 } }), JSON.stringify({ event: { type: 'text', delta: 'from hq' } }), JSON.stringify({ done: true })].join('\n');
        return new Response(body, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }) as unknown as typeof fetch,
    });
    const text = async () => { let t = ''; for await (const e of relay.streamChat!([{ role: 'user', content: 'hi' }], {})) if (e.type === 'text') t += e.delta; return t; };
    expect(await text()).toBe('from hq');
    expect(logs.at(-1)).toMatchObject({ event: 'turn', data: { outcome: 'ok' } });
    up = false;
    await expect(text()).rejects.toMatchObject({ code: 'unreachable' });
    expect(fallbackCalls).toEqual([]);
    expect(logs.at(-1)).toMatchObject({ event: 'fallback', data: { code: 'unreachable', to: null } });
    _resetRelayClientForTest();
    mayPay = true;
    expect(await text()).toBe('from fallback');
    expect(fallbackCalls).toEqual([FALLBACK]);
    expect(logs.at(-1)).toMatchObject({ event: 'fallback', data: { code: 'unreachable' } });
  });
});

describe('FLEET-CHILD-RELAY-PIN-LOST — no pin (or a pin that cannot be used) = the old behavior', () => {
  test('E2 a permanent host with no pin: the ladder receipt (codex here) and two brain names only', async () => {
    const pin = liveInheritedRelayPin(KINDS, { policy: () => policy, env: { ELANOUS_LLM_MODEL: 'gpt-codex-test' }, hasToken: () => true });
    expect(pin.env).toBeNull();
    const port = ladderPort();
    const r = await brainReceiptFor({ who: 'fleet-batch@perm#1', what: 'g1', shape: 'code', how_many: 1 }, contract, port, null);
    expect(r.ok && r.receipt.env).toEqual({ ELANOUS_LLM_MODEL: 'gpt-codex-test', ELANOUS_LLM_PROVIDER: 'openai-codex' });
    const env = await withoutRelayEnv(() => childEnvFor({ ELANOUS_LLM_MODEL: 'gpt-codex-test', ELANOUS_LLM_PROVIDER: 'openai-codex' }));
    expect(env.ELANOUS_LLM_MODEL).toBe('gpt-codex-test');
    expect(env.ELANOUS_BRAIN_RELAY_URL).toBeUndefined();
    expect(env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL).toBeUndefined();
  });

  test('E2 a pin is not kept without a token · with another relay brain as its fallback · without a URL · with the body policy off', () => {
    expect(inheritedRelayPin(PIN_ENV, policy, KINDS, false).env).toBeNull();
    expect(inheritedRelayPin({ ...PIN_ENV, ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: '' }, policy, KINDS, true).env).not.toHaveProperty('ELANOUS_BRAIN_RELAY_FALLBACK_MODEL');
    expect(inheritedRelayPin({ ...PIN_ENV, ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: `hq:${backend}` }, policy, KINDS, true).env).toBeNull();
    expect(inheritedRelayPin({ ...PIN_ENV, ELANOUS_BRAIN_RELAY_URL: '' }, policy, KINDS, true).env).toBeNull();
    expect(inheritedRelayPin(PIN_ENV, RELAY_OFF, KINDS, true).env).toBeNull();
    expect(inheritedRelayPin(PIN_ENV, { ...policy, bodies: { ...policy.bodies, 'spot-capsule': 'off', 'fleet-capsule': 'off' } }, KINDS, true).why).toContain('is off');
  });

  test('E2 a requisition naming its own brain walks the ladder even with a pin', async () => {
    const port = ladderPort();
    const r = await brainReceiptFor({ who: 'fleet-batch@spot#1', what: 'g1', shape: 'code', how_many: 1, brain: 'terra' }, contract, port,
      { env: PIN_ENV, backend, why: 'test' });
    expect(r.ok && r.receipt.env.ELANOUS_LLM_MODEL).toBe('gpt-codex-test');
  });

  test('E2 a child whose placement is known keeps its own prior model as the fallback (the inherited-fallback rule is spot-only)', () => {
    const env = { ...PIN_ENV };
    const door = liveRelayBodyEnv('self-implement', 'own/model-y', { ...childPorts(env), placement: () => ({ onHq: false, why: 'on remote-x' }) });
    expect(door.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL).toBe('own/model-y');
  });
});
