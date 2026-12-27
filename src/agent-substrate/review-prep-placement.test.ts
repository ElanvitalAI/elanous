import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadReviewPlacementPolicy, placeSelfReview, type PlacementHost, type PlacementRunDeps } from './review-placement.js';

const hosts: PlacementHost[] = [
  { host: 'hq-fixture', cap: 0, load1: 80, ncpu: 18 }, // 출처: #54779 synthetic HQ fixture: no general slots, high load.
  { host: 'worker-fixture', cap: 2, load1: 1, ncpu: 8 }, // 출처: #54779 synthetic remote fixture: available slots, low load.
];

test('a prepared remote body takes an HQ local-lane review before the HQ slot; no candidates keeps the slot', async () => {
  const calls: string[] = [];
  let candidates = hosts;
  const d: PlacementRunDeps = {
    hosts: () => ({ localCap: 0, hosts: candidates }),
    place: ({ candidates: cs }) => cs.map(c => c.host),
    isHq: () => true,
    brainChoices: () => (host) => ({ ok: true, role: 'review', host, id: 'fixture', provider: 'fixture', model: 'fixture', billing: 'subscription' as never, account: 'own-account', why: 'ready', skipped: [], failoverLeft: 0 }),
    claimLocalAcp: () => { calls.push('claim-hq'); return () => calls.push('release-hq'); },
    ssh: (_host, command) => { if (command.includes(' self review ')) calls.push('remote-review'); return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') }; },
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
    mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'fixture',
    now: () => 0, sleep: async () => false, log: () => {},
  };
  const run = () => placeSelfReview({ localHost: 'hq-fixture', reviewArgv: ['5601'], prArgs: ['5601'], env: {},
    policy: { ...loadReviewPlacementPolicy(), localSlots: { terra: 1 } }, brain: { reviewer: 'terra' } as never,
    runLocal: async () => { calls.push('hq-review'); return 0; } }, d);
  expect(await run()).toBe(0);
  expect(calls).toEqual(['remote-review']);
  calls.length = 0;
  candidates = [hosts[0]!];
  expect(await run()).toBe(0);
  expect(calls).toEqual(['claim-hq', 'hq-review', 'release-hq']);
});

test.each(['missing before dispatch', '127 after dispatch', 'preflight timeout', 'mixed hosts'] as const)('HQ fallback distinguishes %s', async (mode) => {
  const calls: string[] = [];
  const d: PlacementRunDeps = {
    hosts: () => ({ localCap: 0, hosts: mode === 'mixed hosts' ? [...hosts, { ...hosts[1]!, host: 'worker-two' }] : hosts }), place: ({ candidates }) => candidates.map(c => c.host), isHq: () => true,
    brainChoices: () => host => ({ ok: true, role: 'review', host, id: 'fixture', provider: 'fixture', model: 'fixture', billing: 'subscription' as never, account: 'own-account', why: 'ready', skipped: [], failoverLeft: 0 }),
    claimLocalAcp: () => { calls.push('claim'); return () => calls.push('release'); },
    ssh: (host, command) => {
      if (command.includes('test -x')) { calls.push('preflight'); return { rc: mode === 'missing before dispatch' || mode === 'mixed hosts' && host === 'worker-fixture' ? 127 : mode === 'preflight timeout' ? null : 0 }; }
      if (command.includes(' self review ')) { calls.push('remote'); return { rc: 127 }; }
      return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') };
    },
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
    mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'fixture', now: () => 0, sleep: async () => false, log: () => {},
  };
  const rc = await placeSelfReview({ localHost: 'hq-fixture', reviewArgv: ['5601'], prArgs: ['5601'], env: {},
    policy: { ...loadReviewPlacementPolicy(), localSlots: { terra: 1 } }, brain: { reviewer: 'terra' } as never,
    runLocal: async () => { calls.push('local'); return 0; } }, d);
  if (mode === 'missing before dispatch') {
    expect(rc).toBe(0);
    expect(calls).toEqual(['preflight', 'claim', 'local', 'release']);
  } else {
    expect(rc).toBe(75);
    expect(calls).toEqual(mode === 'mixed hosts' ? ['preflight', 'preflight', 'remote'] : mode === '127 after dispatch' ? ['preflight', 'remote'] : ['preflight']);
  }
});

test('real preflight rejects a missing executable without starting a remote body', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-preflight-'));
  const calls: string[] = [];
  try {
    const d: PlacementRunDeps = {
      hosts: () => ({ localCap: 0, hosts }), place: ({ candidates }) => candidates.map(c => c.host), isHq: () => true,
      brainChoices: () => host => ({ ok: true, role: 'review', host, id: 'fixture', provider: 'fixture', model: 'fixture', billing: 'subscription' as never, account: 'own-account', why: 'ready', skipped: [], failoverLeft: 0 }),
      claimLocalAcp: () => { calls.push('claim'); return () => calls.push('release'); },
      ssh: (_host, command) => {
        if (command.includes('test -x')) return { rc: spawnSync('sh', ['-c', command]).status };
        if (command.includes(' self review ')) calls.push('remote');
        return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') };
      },
      localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
      mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'fixture', now: () => 0, sleep: async () => false, log: () => {},
    };
    const rc = await placeSelfReview({ localHost: 'hq-fixture', reviewArgv: ['5601'], prArgs: ['5601'], env: {},
      policy: { ...loadReviewPlacementPolicy(), remoteCwd: root, remoteEntry: join(root, 'missing'), localSlots: { terra: 1 } },
      brain: { reviewer: 'terra' } as never, runLocal: async () => { calls.push('local'); return 0; } }, d);
    expect(rc).toBe(0);
    expect(calls).toEqual(['claim', 'local', 'release']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
