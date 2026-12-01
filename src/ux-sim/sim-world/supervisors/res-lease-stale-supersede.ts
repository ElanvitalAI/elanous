// SIM-WORLD supervisors · RES-LEASE-STALE-SUPERSEDE (0.4.3 P0 · GUARDIAN):
// Proves that:
// 1. A host with a stale (3-day-old) `requested` lease accepts a fresh `start` immediately (no "already has lease" block)
// 2. An expired `active` ghost lease past endsAt is hidden from live view and superseded immediately by a new start
// 3. `dueLeases` auto-expires stale requested leases past TTL and leaves 0 ghost leases on the board
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  dueLeases,
  isLeaseLiveAt,
  liveLease,
  loadLeases,
  markRequesterDone,
  requestLease,
  saveLeases,
  type Lease,
} from '../../../res-graphs/burst.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];

async function sceneLeaseStaleSupersede(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const oldTime = new Date('2026-11-28T05:00:00Z');
  const now = new Date('2026-12-01T05:45:00Z');
  for (const seed of seeds(ctx.seed)) {
    const root = join(ctx.universeRoot, `res-lease-stale-${seed}`);
    mkdirSync(root, { recursive: true });
    const hostA = `cloud-a-${seed}`;
    const hostB = `cloud-b-${seed}`;
    const hostC = `cloud-c-${seed}`;

    // 1. Stale 3-day-old requested lease on hostA -> start immediately grants new lease, 0 ghost leases
    const staleReq = requestLease(root, { host: hostA, ttlMin: 60, reason: `s${seed}-old`, requester: 'OP' }, oldTime);
    if (liveLease(loadLeases(root), hostA, now) !== undefined) {
      return fail('stale-requested-hidden', `seed ${seed}: ghost requested lease still live`);
    }
    const freshA = requestLease(root, { host: hostA, ttlMin: 120, reason: `s${seed}-fresh`, requester: 'OP' }, now);
    if (freshA.state !== 'requested' || loadLeases(root).find(l => l.id === staleReq.id)?.state !== 'stopped') {
      return fail('stale-requested-superseded', `seed ${seed}: fresh=${freshA.state}`);
    }

    // 2. Expired active ghost lease on hostB -> hidden from live view & immediately superseded by start
    const ghostB: Lease = {
      id: `L-${hostB}-20261126T00`,
      host: hostB,
      ttlMin: 120,
      budgetUsd: null,
      reason: `s${seed}-ghost-active`,
      requester: 'OP',
      state: 'active',
      requestedAt: '2026-11-26T00:00:00Z',
      startedAt: '2026-11-26T00:00:00Z',
      endsAt: '2026-11-26T02:00:00Z',
    };
    saveLeases(root, [...loadLeases(root), ghostB]);
    if (liveLease(loadLeases(root), hostB, now) !== undefined) {
      return fail('ghost-active-hidden', `seed ${seed}: expired active lease still live`);
    }
    const freshB = requestLease(root, { host: hostB, ttlMin: 90, reason: `s${seed}-replace-ghost`, requester: 'OP' }, now);
    if (freshB.state !== 'requested' || loadLeases(root).find(l => l.id === ghostB.id)?.state !== 'stopped') {
      return fail('ghost-active-superseded', `seed ${seed}: freshB=${freshB.state}`);
    }

    // 3. Stale requested lease on hostC -> auto-expired by dueLeases; stopping freshA stops immediately
    requestLease(root, { host: hostC, ttlMin: 30, reason: `s${seed}-stale-c`, requester: 'OP' }, oldTime);
    const due = dueLeases(root, now);
    if (due.some(d => d.lease.host === hostC)) {
      return fail('due-auto-expires-stale', `seed ${seed}: stale hostC still due`);
    }
    const stoppedA = markRequesterDone(root, hostA, now);
    if (stoppedA.state !== 'stopped') {
      return fail('stop-requested-immediate', `seed ${seed}: state=${stoppedA.state}`);
    }

    const ghosts = loadLeases(root).filter(l => !isLeaseLiveAt(l, now) && (l.state === 'requested' || l.state === 'active'));
    if (ghosts.length !== 0) {
      return fail('zero-ghost-leases', `seed ${seed}: ghosts=${ghosts.length}`);
    }
    const receipts = readFileSync(join(root, 'receipts.jsonl'), 'utf8');
    if (!receipts.includes('lease-expired') || !receipts.includes('lease-superseded')) {
      return fail('receipts-present', `seed ${seed}: missing expire/supersede receipt`);
    }
    ctx.recorder.event('sup:res-lease-stale-supersede', { seed, freshA: freshA.id, freshB: freshB.id, ghosts: ghosts.length });
  }
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'RES-LEASE-STALE-SUPERSEDE',
    title: 'RES-LEASE-STALE-SUPERSEDE: stale requested & expired active leases auto-expire, immediately superseded by new start, 0 ghost leases',
    run: sceneLeaseStaleSupersede,
  },
];
