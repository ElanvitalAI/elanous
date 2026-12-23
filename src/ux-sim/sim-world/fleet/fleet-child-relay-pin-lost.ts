// FLEET-CHILD-RELAY-PIN-LOST — production receipt, capsule env, door and relay client with synthetic devices.
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { brainReceiptFor, loadSupplyContract, type BrainSupplyPort } from '../../../kit/brain-supply/index.js';
import { inheritedRelayPin, liveRelayBodyEnv } from '../../../llm/brain-relay/body-door.js';
import { makeHqRelayProvider, _resetRelayClientForTest } from '../../../llm/brain-relay/client.js';
import { loadRelayPolicy, RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CHILD-RELAY-PIN-LOST', title: 'Fleet children retain the HQ relay pin',
  async run(ctx) {
    const policy = loadRelayPolicy(resolve(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml')).policy;
    const pinEnv = { ELANOUS_LLM_MODEL: 'hq:codex', ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_BRAIN_RELAY_URL: 'http://relay.test:7841', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fallback/model-x' };
    const kinds = ['spot-capsule', 'fleet-capsule'];
    const pings: string[] = [];
    const supply: BrainSupplyPort = {
      resolve: name => ({ name, model: name === 'terra' ? 'gpt-codex-test' : `agy:${name}`, ...(name === 'terra' ? { provider: 'openai-codex' } : {}), billing: 'subscription' }),
      seed: b => ({ ELANOUS_LLM_MODEL: b.model, ...(b.provider ? { ELANOUS_LLM_PROVIDER: b.provider } : {}) }),
      ping: async b => { pings.push(b.model); return b.provider === 'openai-codex' ? { ok: true, toolCalls: 1 } : { ok: false, toolCalls: 0, reason: 'unavailable' }; },
      now: () => Date.parse('2026-12-11T02:15:00Z'),
    };
    const failures: string[] = [];
    const check = (ok: unknown, message: string) => { if (!ok) failures.push(message); };
    const pin = inheritedRelayPin(pinEnv, policy, kinds, true);
    const receipt = await brainReceiptFor({ who: 'fleet@spot', what: 'g1', shape: 'code', how_many: 1 }, loadSupplyContract(), supply,
      pin.env ? { env: pin.env, backend: pin.backend, why: pin.why } : null);
    check(receipt.ok && receipt.receipt.env.ELANOUS_LLM_MODEL === 'hq:codex' && pings.length === 0, 'pinned receipt or unexpected ladder');
    const childEnv = async (brainEnv: Record<string, string>) => {
      let seen: Record<string, string> = {};
      const driver = createChildHarnessFleetDriver({
        git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
        start: (_argv, _cwd, env) => {
          seen = { ...env };
          const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
          setTimeout(() => child.emit('close', 1), 1);
          return child as unknown as ChildProcess;
        }, rssBytes: () => null,
      }, { salvagePushPolicy: null, afterDone: null });
      const fleet = loadWorkerFleetPolicy();
      await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo: ctx.universeRoot, brainEnv, brainReceipt: 'brain-x' } }, fleet.drivers['child-harness']!, () => {}, fleet);
      return seen;
    };
    const env = await childEnv(receipt.ok ? receipt.receipt.env : {});
    check(env.ELANOUS_LLM_MODEL === 'hq:codex' && env.ELANOUS_LLM_PROVIDER === 'openrouter' && env.ELANOUS_BRAIN_RELAY_URL === 'http://relay.test:7841' && env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL === 'fallback/model-x', 'child pin');
    const door = liveRelayBodyEnv('self-implement', 'gpt-codex-test', { policy: () => policy, placement: () => ({ onHq: null, why: 'unknown' }), env, advertisedUrl: () => null, hasToken: () => true });
    check(door.ELANOUS_LLM_MODEL === 'hq:codex' && door.ELANOUS_BRAIN_RELAY_URL === 'http://relay.test:7841' && door.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL === 'fallback/model-x', 'child door');
    let up = true;
    const calls: string[] = [];
    const logs: string[] = [];
    const fallback = { name: 'fallback', defaultModel: 'fallback/model-x', available: () => true, async *chat() { yield 'fallback'; }, async *streamChat(_m, o) { calls.push(String(o?.model)); yield { type: 'text', delta: 'fallback' } as LLMStreamEvent; } } as LLMProvider;
    const relay = makeHqRelayProvider('codex', { url: () => door.ELANOUS_BRAIN_RELAY_URL, token: () => 'test-token', capsuleBase: () => 'test-capsule', turnTimeoutMs: () => 5000, restartWaitMs: 0, fallback: async () => ({ provider: fallback, model: door.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL! }), log: (event) => logs.push(event), fetch: (async () => { if (!up) throw new Error('ECONNREFUSED'); return new Response('{"admitted":{"ref":"hq:codex","waitedMs":0}}\n{"event":{"type":"text","delta":"hq"}}\n{"done":true}', { status: 200, headers: { 'content-type': 'application/x-ndjson' } }); }) as unknown as typeof fetch });
    const turn = async () => { let text = ''; for await (const e of relay.streamChat!([{ role: 'user', content: 'hi' }], {})) if (e.type === 'text') text += e.delta; return text; };
    try {
      const first = await turn(); check(first === 'hq' && logs.includes('turn'), 'first relayed turn: ' + first + ' ' + logs.join(','));
      up = false;
      const second = await turn(); check(second === 'fallback' && calls.join() === 'fallback/model-x' && logs.includes('fallback'), 'relay failure fallback: ' + second + ' ' + calls.join(',') + ' ' + logs.join(','));
    } finally { _resetRelayClientForTest(); }
    const noPin = inheritedRelayPin({}, policy, kinds, true);
    check(noPin.env === null && inheritedRelayPin(pinEnv, policy, kinds, false).env === null && inheritedRelayPin(pinEnv, RELAY_OFF, kinds, true).env === null, 'unusable pin');
    const old = await brainReceiptFor({ who: 'fleet@permanent', what: 'g1', shape: 'code', how_many: 1 }, loadSupplyContract(), supply, null);
    const oldEnv = await childEnv(old.ok ? old.receipt.env : {});
    check(old.ok && old.receipt.env.ELANOUS_LLM_MODEL === 'gpt-codex-test' && oldEnv.ELANOUS_LLM_PROVIDER === 'openai-codex' && !oldEnv.ELANOUS_BRAIN_RELAY_URL && !oldEnv.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL, 'unpinned host');
    ctx.recorder.event('fleet.relay-pin', { relayed: logs.includes('turn'), fallback: calls[0], failures });
    return failures.length ? simWorldFailure(failures.join('; '), failures.join('; ')) : { ok: true };
  },
}];
