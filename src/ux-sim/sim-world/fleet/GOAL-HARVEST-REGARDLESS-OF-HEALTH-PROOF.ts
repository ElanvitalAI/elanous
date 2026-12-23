import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { loadHqRelayMissionPolicy } from '../../../agent-mission/hq-relay-mission.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import type { CollectHost } from '../../../llm/brain-relay/collect-peer.js';
import { makeMissionShipper } from '../../../llm/brain-relay/mission-shipping.js';
import { makePregatePullHandlers } from '../../../llm/brain-relay/pregate-pull.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import type { SimWorldScenario } from '../types.js';
import { runMission } from './fleet-relay-mission-yield.js';

// 12-22 16:13-16:38: five finished missions were refused once each and became failed goals although their worker answered.
// The real mission worker commits, then hands its branch to the real HQ relay handler. Only the tailnet, the facts and the PR step are played.
const id = 'GOAL-HARVEST-REGARDLESS-OF-HEALTH-PROOF';
const worker = 'sim-spot', address = '100.64.0.7';
const peers = [{ hostName: worker, ips: [address], dnsName: 'sim-spot.example', online: true }];
type Row = CollectHost & { health?: string; registryHealth?: string };

async function finish(root: string, facts: (call: number) => readonly Row[], spots: () => readonly string[], seenPeers: (call: number) => typeof peers = () => peers) {
  const policy = { ...RELAY_OFF, enabled: true };
  const launched: Record<string, unknown>[] = [];
  let calls = 0;
  const responses: number[] = [];
  const shipMission = makeMissionShipper({
    peers: async () => seenPeers(++calls), hosts: () => facts(calls), spots,
    launch: async input => { launched.push(input); return { head: String(input.expectedHead), url: 'https://hq.invalid/pull/17' }; },
  });
  const handler = makeBrainRelayHandler({
    policy: () => policy, admission: new RelayAdmission(policy), token: () => 'sim', tailnetPeer: () => address, refOf: () => null,
    provider: () => { throw new Error('a shipment never starts a brain'); }, endSession: () => 0, record: () => {}, shipMission,
  });
  const run = await runMission(root, 'dirty', undefined, async body => {
    const response = await handler.handle(new Request('http://hq.invalid/v1/brain/relay/ship-mission', {
      method: 'POST', headers: { authorization: 'Bearer sim' }, body: JSON.stringify({ capsule: worker, ...body }),
    }));
    responses.push(response.status);
    return response;
  });
  return { ...run, launched, calls, responses };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Finished work is received from a red, draining or briefly unknown worker, and never from a stranger',
  async run(ctx) {
    const active: Row = { host: worker, state: 'active', hq: false };
    const { shipAttempts, shipRetryMs } = loadHqRelayMissionPolicy();
    const none = () => [] as string[];
    const cases = {
      'red-after-finish': { facts: () => [{ ...active, health: 'unhealthy', registryHealth: 'down' }], spots: none, calls: 1, done: true },
      'draining-spot': { facts: () => [], spots: () => [worker], calls: 1, done: true },
      'second-try': { facts: (call: number) => call < 2 ? [] : [active], spots: none, calls: 2, done: true },
      'peers-unreadable-once': { facts: () => [active], spots: none, seen: (call: number) => call < 2 ? [] : peers, calls: 2, done: true },
      'never-known': { facts: () => [], spots: none, calls: shipAttempts, done: false },
      stranger: { facts: () => [active], spots: () => [worker], seen: () => [{ ...peers[0]!, ips: ['100.64.0.9'] }], calls: 1, done: false },
      'peers-throw-once': { facts: () => [active], spots: none, seen: (call: number) => { if (call === 1) throw new Error('peers'); return peers; }, calls: 2, done: true },
      'hosts-throw-once': { facts: (call: number) => { if (call === 1) throw new Error('hosts'); return [active]; }, spots: none, calls: 2, done: true },
      retired: { facts: () => [{ ...active, state: 'retired' as const }], spots: () => [worker], calls: 1, done: false },
    };
    for (const [name, c] of Object.entries(cases)) {
      ctx.recorder.step(name);
      const root = mkdtempSync(join(tmpdir(), 'harvest-'));
      let r: Awaited<ReturnType<typeof finish>>;
      try { r = await finish(root, c.facts, c.spots, 'seen' in c ? c.seen : undefined); }
      finally { rmSync(root, { recursive: true, force: true }); }
      ctx.recorder.event('harvest.collect', { name, calls: r.calls, status: r.status, launched: r.launched.length });
      try {
        assert.equal(r.status, c.done ? 'completed' : 'failed');
        assert.equal(r.calls, c.calls);
        if (name.endsWith('throw-once')) assert.deepEqual(r.responses, [503, 200]);
        if (name === 'retired') assert.deepEqual(r.responses, [403]);
        assert.equal(r.launched.length, c.done ? 1 : 0);
        assert.deepEqual(r.waits, Array.from({ length: c.calls - 1 }, (_, i) => shipRetryMs * (i + 1)));
        if (c.done) assert.match(r.receipt, /https:\/\/hq\.invalid\/pull\/17/);
        else assert.match(String(r.error), name === 'never-known' ? /kept on sim-spot.*shipment-host-unknown/ : /shipment-peer-mismatch/);
      } catch (failure) { return { ok: false, diff: `${name}: ${JSON.stringify({ status: r.status, error: r.error, calls: r.calls, responses: r.responses })} ${String(failure)}` }; }
    }
    // The receipt reaches the same real HTTP relay door, with a retired row and spot ledger together.
    const policy = { ...RELAY_OFF, enabled: true };
    const uploadPregateReceipt = makePregatePullHandlers({ peers: async () => peers,
      hosts: () => [{ ...active, state: 'retired' }], spots: () => [worker] }).uploadPregateReceipt;
    const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'sim',
      tailnetPeer: () => address, refOf: () => null, provider: () => { throw new Error('unexpected'); },
      endSession: () => 0, record: () => {}, uploadPregateReceipt });
    const response = await relay.handle(new Request('http://hq.invalid/v1/brain/relay/pregate/receipt', {
      method: 'POST', headers: { authorization: 'Bearer sim' }, body: JSON.stringify({ capsule: worker, host: worker }),
    }));
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { error: { code: string } }).error.code, 'pregate-peer-mismatch');
    return { ok: true };
  },
}];
