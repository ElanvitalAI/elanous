// Synthetic transport events at the live review placement entry point; no cloud/credentials.
// Observation: dispatch/outbox-retained. Basis: preemptible world fact + policy relay cap.
// Recovery: retry wait preserves the body outbox; HQ imports findings before acknowledging.
// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd): n/a;
// this cell changes placement/receipt decisions, not process spawning or ownership.
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isolateReviewState } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { loadReviewPlacementPolicy, parseReviewPlacementPolicy, placeSelfReview, mergeOutboxRows,
  withRelayHosts, EX_TEMPFAIL, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import { placedReviewBrain, REVIEW_BRAIN_ENV, RELAY_REVIEW_ACCOUNT, type ReviewBrainRequest,
  type PlacedReviewBrain } from '../../../agent-substrate/review-brain-placement.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { type Reviewer, decideReviewer, reviewerModel, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';

const state = isolateReviewState();
const policyPath = new URL('../../../../graphs/policies/review-host-caps.yaml', import.meta.url);
const policy = () => ({ ...loadReviewPlacementPolicy(), localSlots: {} });
const reviewer = Object.keys(policy().relay!.backends)[0]! as Reviewer;
const backend = policy().relay!.backends[reviewer]!;
const relayUrl = `http://relay.invalid:${loadRelayPolicy(new URL('../../../../graphs/policies/llm/mix.yaml', import.meta.url).pathname).policy.listenPort}`;
const receipt = { pr: '1', reviewed: true, verdict: 'pass', reviewer };

type Event = 'complete' | 'relay-down' | 'files-missing' | 'files-invalid' | 'outbox-missing' | 'sign-failed' | 'preempted';
function scene(event: Event = 'complete', preemptible = true) {
  const commands: string[] = [], lookups: string[] = [], logs: string[] = [];
  const brains: PlacedReviewBrain[] = [], delivered: unknown[] = [];
  const hq = join(state.root, 'hq'), body = join(state.root, 'body');
  const rel = 'stage-ledger/review.jsonl';
  const row = { phase: 'result', outcome: 'ok', meta: receipt };
  mkdirSync(join(body, 'stage-ledger'), { recursive: true });
  writeFileSync(join(body, rel), JSON.stringify(row) + '\n');
  const deps: PlacementRunDeps = {
    hosts: () => ({ localCap: 0, hosts: withRelayHosts([], [{ host: 'worker.invalid', preemptible,
      cap: null, load1: 0, ncpu: 8 }], policy().relay!.cap) }),
    place: ({ candidates }) => candidates.map(c => c.host),
    brainChoices: () => host => {
      lookups.push(host);
      return { ok: true, host, role: 'review', id: backend, provider: backend,
        model: reviewerModel(reviewer, loadReviewMixPolicy()), billing: 'subscription' as never,
        account: 'synthetic-stale-login', why: 'synthetic cached login', skipped: [], failoverLeft: 0 };
    },
    relayFor: () => () => event === 'relay-down' ? { refused: 'synthetic relay unavailable' } : { backend, url: relayUrl },
    ssh: (_host, command) => {
      commands.push(command);
      if (command.includes(' self review ')) {
        const raw = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
        brains.push(placedReviewBrain({ [REVIEW_BRAIN_ENV]: raw })!);
        return event === 'preempted' ? { rc: 255 } : { rc: 0, stdout: Buffer.from(JSON.stringify(receipt)) };
      }
      if (command.includes('find .')) return { rc: 0, stdout: event === 'files-missing' ? undefined : Buffer.from(JSON.stringify(receipt)) };
      if (command.includes('tar -cf')) return { rc: 0, stdout: event === 'outbox-missing' ? undefined : Buffer.from('synthetic-outbox-transfer') };
      return { rc: 0 };
    },
    localFiles: () => null, overCapAllow: () => null, seedOutbox: () => null,
    takeFiles: data => {
      if (event === 'files-invalid') throw Error('synthetic unpack failure');
      mkdirSync(hq, { recursive: true });
      writeFileSync(join(hq, 'receipt.json'), data);
    },
    mergeOutbox: async () => ({ appended: mergeOutboxRows(body, hq),
      jud: event === 'sign-failed' ? [{ pr: '1', ok: false, error: 'synthetic signer unavailable' }] : [] }),
    callId: () => 'synthetic-review', sleep: async () => false, now: () => 0,
    log: name => logs.push(name),
  };
  const decision = { ...decideReviewer({ pr: 1, policy: loadReviewMixPolicy(), signals: null }),
    reviewer, primary: reviewer, order: [reviewer], fallback: [] };
  const run = () => placeSelfReview({ localHost: 'controller.invalid', reviewArgv: ['1', '--json'], prArgs: ['1'],
    policy: policy(), env: {}, brain: { reviewer, decision } as ReviewBrainRequest,
    takeResults: rows => delivered.push(...rows) }, deps);
  return { run, commands, lookups, brains, delivered, logs, hq, rel, row };
}

test('preemptible body ignores a cached login, pins the policy relay and returns findings to HQ', async () => {
  const s = scene();
  expect(await s.run()).toBe(0);
  expect(s.lookups).not.toContain('worker.invalid');
  expect(s.brains[0]).toMatchObject({ account: RELAY_REVIEW_ACCOUNT, relay: { backend, url: relayUrl } });
  expect(JSON.parse(readFileSync(join(s.hq, 'receipt.json'), 'utf8'))).toEqual(receipt);
  expect(JSON.parse(readFileSync(join(s.hq, s.rel), 'utf8'))).toEqual(s.row);
  expect(s.delivered).toEqual([receipt]);
  expect(s.logs).toContain('outbox-merged');
  // Replayed receipt imports remain idempotent at the actual HQ ledger writer.
  expect(await s.run()).toBe(0);
  expect(readFileSync(join(s.hq, s.rel), 'utf8').trim().split('\n')).toHaveLength(1);
});

test('relay down never falls back to the preemptible body login', async () => {
  const s = scene('relay-down');
  expect(await s.run()).toBe(EX_TEMPFAIL);
  expect(s.brains).toEqual([]);
  expect(s.delivered).toEqual([]);
});

for (const event of ['files-missing', 'files-invalid', 'outbox-missing', 'sign-failed'] as const) {
  test(`${event}: HQ withholds success and retains the outbox for recovery`, async () => {
    const s = scene(event);
    expect(await s.run()).toBe(EX_TEMPFAIL);
    expect(s.logs).toContain('outbox-retained');
    expect(s.commands.some(c => c.startsWith('rm -rf'))).toBe(false);
    expect(s.delivered).toEqual([]);
  });
}

test('preemption cannot publish a successful result', async () => {
  const s = scene('preempted');
  expect(await s.run()).toBe(EX_TEMPFAIL);
  expect(s.delivered).toEqual([]);
  expect(s.logs).toContain('host-refused');
});

test('permanent bodies keep their existing account route', async () => {
  const s = scene('complete', false);
  expect(await s.run()).toBe(0);
  expect(s.brains[0]?.relay).toBeUndefined();
  expect(s.lookups).toContain('worker.invalid');
});

test('relay cap is clamped on read and explicit zero remains a stop', () => {
  const doc = parse(readFileSync(policyPath, 'utf8'));
  const registry = readOpsRegistry(new URL('../../../../graphs/policies/ops-values.yaml', import.meta.url).pathname);
  const bound = registry.keys.find(k => k.pattern === 'review-host-caps.yaml#placement.relay.cap')!;
  doc.placement.relay.cap = bound.max! + 1;
  expect(parseReviewPlacementPolicy(doc).relay?.cap).toBe(bound.max);
  doc.placement.relay.cap = 0;
  expect(parseReviewPlacementPolicy(doc).relay?.cap).toBe(0);
  expect(withRelayHosts([{ host: 'worker.invalid', cap: 0, load1: 0, ncpu: 8 }],
    [{ host: 'worker.invalid', preemptible: true, cap: null, load1: 0, ncpu: 8 }], policy().relay!.cap)[0])
    .toMatchObject({ preemptible: true, cap: 0 });
});
