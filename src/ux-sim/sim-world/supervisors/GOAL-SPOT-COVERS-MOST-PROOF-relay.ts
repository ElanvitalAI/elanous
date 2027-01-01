import { deepStrictEqual, ok } from 'node:assert/strict';
import { relayReviewChoice, placedReviewArgv, placedReviewBrain, REVIEW_BRAIN_ENV, type ReviewBrainRequest } from '../../../agent-substrate/review-brain-placement.js';
import { loadReviewPlacementPolicy, placeSelfReview, withRelayHosts, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import type { Reviewer } from '../../../kit/review-mix/index.js';
import { join } from 'node:path';
import { emptyFleet, nodeHand, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { batchOut } from '../fleet/spot-implement-role.js';

export async function checkReviewRegistration(root: string): Promise<void> {
  for (const ready of [true, false]) {
    const answer = async () => ({ ok: ready, detail: ready ? 'ready' : 'offline' });
    const world = spotWorld(join(root, `review-role-${ready}`), {
      lease: async () => ({ ok: true, detail: 'leased' }),
      readBatch: () => batchOut([{ id: 'proof', state: 'done', summary: 'CHILD_RESULT proof pr=123 head=aaaaaaaaaaaa' }]),
      relay: { hqUrl: () => ({ url: 'http://relay.invalid', why: 'test' }), writeUrl: answer, renew: answer, status: answer, notice: answer },
    });
    const deps = world.deps();
    const offer = deps.policy.offers.find(o => o.market === 'spot');
    if (!offer) throw Error('synthetic spot offer missing');
    const worker: SpotWorker = { host: 'spot-test', offerId: offer.id, provider: offer.provider, market: 'spot', region: offer.region,
      zone: offer.zone, type: offer.type, instanceId: 'i-test', publicIp: null, tailnetIp: null, hourlyUsd: 0.2,
      state: 'ready', launchedAt: deps.now.toISOString(), stateAt: deps.now.toISOString(), ramGiB: 64 };
    saveFleet(deps, { ...emptyFleet(), workers: [worker] });
    const result = await nodeHand(deps, 'hand-proof', worker.host, 'batch');
    deepStrictEqual(result.outcome, ready ? 'ok' : 'held');
    const roles = world.registry[worker.host]?.roles;
    deepStrictEqual(Array.isArray(roles) && roles.includes('review'), ready);
  }
}

export async function checkRelayReview(): Promise<void> {
  const policy = loadReviewPlacementPolicy();
  const relay = policy.relay!;
  ok(relay.cap >= 2);
  ok(relay.routePurposes.includes('review'));
  const spot = 'spot-synthetic';
  const hosts = withRelayHosts([{ host: 'mshq', cap: 0, load1: 40, ncpu: 18 }], [{ host: spot, cap: null, load1: 0.2, ncpu: 8 }], relay.cap);
  deepStrictEqual(hosts.find(host => host.host === spot)?.cap, relay.cap);
  for (const [reviewer, backend] of [['terra', 'codex'], ['claude-acp', 'claude'], ['gemini-acp', 'agy'], ['grok', null]] as const) {
    const dispatched: Array<{ host: string; brain: ReturnType<typeof placedReviewBrain> }> = [];
    const deps: PlacementRunDeps = {
      place: ({ candidates }) => candidates.map(c => c.host), out: () => {}, hosts: () => ({ localCap: 0, hosts: backend === null ? [...hosts, { host: 'minim5', cap: 4, load1: 0.1, ncpu: 10 }] : hosts }), isHq: () => true,
      brainChoices: () => host => host === 'minim5'
        ? { ok: true, role: 'review', host, id: 'grok', provider: 'grok', model: 'grok', billing: 'subscription' as never, account: 'default', why: 'signed in', skipped: [], failoverLeft: 0 }
        : { ok: false, role: 'review', host, refused: 'not signed in', skipped: [], allOut: true },
      relayFor: () => (host: string, reviewer: Reviewer) => relayReviewChoice({ reviewer, host,
        hostKind: host === spot ? { kind: 'relay', why: 'synthetic spot' } : { kind: 'permanent', why: 'named permanent host' }, backends: relay.backends,
        backendEnabled: () => true, pin: { url: 'http://100.64.0.1:7841', why: 'serving' } }),
      recordRetryFailure: () => {}, ssh: (host, command) => {
        if (command.includes(' self review ')) {
          const raw = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
          dispatched.push({ host, brain: placedReviewBrain({ NODE_ENV: 'test', [REVIEW_BRAIN_ENV]: raw }) });
        }
        return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') };
      },
      localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
      mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'spot-proof', sleep: async () => false,
      log: () => {}, now: () => Date.parse('2026-12-11T14:00:00Z'), fail: () => {},
    };
    const result = await placeSelfReview({ localHost: 'mshq', reviewArgv: ['45301'], prArgs: ['45301'], env: { NODE_ENV: 'test' },
      policy: { ...policy, localSlots: {} }, brain: { reviewer } as unknown as ReviewBrainRequest,
      remoteArgv: brain => placedReviewArgv('45301', [], [], brain, false) }, deps);
    if (backend === null) {
      deepStrictEqual(result, 0);
      deepStrictEqual(dispatched.length, 1);
      deepStrictEqual(dispatched[0]?.host, 'minim5');
      deepStrictEqual(dispatched[0]?.brain?.reviewer, 'grok');
      deepStrictEqual(dispatched[0]?.brain?.relay, undefined);
    } else {
      deepStrictEqual(result, 0);
      deepStrictEqual(dispatched.length, 1);
      deepStrictEqual(dispatched[0]?.host, spot);
      deepStrictEqual(dispatched[0]?.brain?.reviewer, reviewer);
      deepStrictEqual(dispatched[0]?.brain?.relay?.backend, backend);
    }
  }
}
