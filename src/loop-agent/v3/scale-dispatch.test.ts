// JUDGE-SCALE-OUT-WIRE — the dispatch node over its deps (persisted state across wakes · worker_hosts registration · one L0 card
// per budget episode · work sources) and the shared door's body walk. Literal expectations · neutral host names.
import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { lintAgentDir } from './agent-yaml.js';
import { runAgentBody } from './kind-runners.js';
import { judgeQueueItems, reviewWaitItems, scaleDispatchOnce, scaleLine, type ScaleDispatchDeps } from './scale-dispatch.js';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import type { ScaleL0Card } from '../../kit/loop-scale-out/index.js';

const REPO = resolve(import.meta.dir, '../../..');
const agent = (id: string) => lintAgentDir(join(REPO, 'graphs', 'loop-agents', id), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled!;
const T0 = Date.parse('2026-12-01T09:00:00.000Z');

function deps(over: Partial<ScaleDispatchDeps> & Pick<ScaleDispatchDeps, 'registry' | 'nowMs'>): ScaleDispatchDeps {
  return {
    agent: agent('judge-butler'), incoming: () => [], hosts: () => [{ name: 'sim-host-a', freeSlots: 4, healthy: true }, { name: 'sim-host-b', freeSlots: 4, healthy: true }],
    budgetGate: { authorize: () => ({ ok: true }) }, supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {}, ...over,
  };
}

test('judgeQueueItems: sign/missing/security rows → judge-candidate/e4-run/security-review · entry time stands in for the head', () => {
  const items = judgeQueueItems({ queue: [
    { cell: 'CELL-A', reason: 'sign', since: '2026-12-01T08:50:00.000Z' },
    { cell: 'CELL-B', reason: 'missing', since: '2026-12-01T08:55:00.000Z' },
    { cell: 'CELL-C', reason: 'security', since: '2026-12-01T08:58:00.000Z' },
    { cell: 'CELL-D', reason: 'other' },
  ] }, T0, 120_000);
  expect(items.map((i) => [i.cell, i.kind, i.enqueuedAtMs, i.estDurationMs])).toEqual([
    ['CELL-A', 'judge-candidate', Date.parse('2026-12-01T08:50:00.000Z'), 120_000],
    ['CELL-B', 'e4-run', Date.parse('2026-12-01T08:55:00.000Z'), 120_000],
    ['CELL-C', 'security-review', Date.parse('2026-12-01T08:58:00.000Z'), 120_000],
  ]);
  expect(items[0]!.head).toBe(Date.parse('2026-12-01T08:50:00.000Z').toString(16).padStart(12, '0'));
  expect(judgeQueueItems(null, T0, 1)).toEqual([]);
});

test('reviewWaitItems: PR@head → security-review with the PR number', () => {
  const [i] = reviewWaitItems([{ pr: 41000, head: 'abcdef0123456789', since: '2026-12-01T08:59:00.000Z' }], T0, 120_000);
  expect([i!.id, i!.kind, i!.pr, i!.cell]).toEqual(['PR#41000@abcdef012345', 'security-review', 41000, 'PR-41000']);
});

test('two wakes share state through the table beside WorkerRegistryStore · hosts registered once · status line', () => {
  const registry = new WorkerRegistryStore(':memory:', () => new Date(T0));
  try {
    const items = judgeQueueItems({ queue: Array.from({ length: 12 }, (_, k) => ({ cell: `CELL-${k}`, reason: 'sign', since: '2026-12-01T08:51:00.000Z' })) }, T0, 120_000);
    const a = scaleDispatchOnce(deps({ registry, nowMs: T0, incoming: () => items }));
    expect([a.leased, a.hostsRegistered]).toEqual([8, ['sim-host-a', 'sim-host-b']]);
    expect([a.status.capsules, a.status.queued, a.status.byHost]).toEqual([8, 4, { 'sim-host-a': 4, 'sim-host-b': 4 }]);
    // a second wake (a new process) sees the same 8 leases and 4 waiting · the same items again coalesce · no host re-registered
    const b = scaleDispatchOnce(deps({ registry, nowMs: T0 + 5_000, incoming: () => items }));
    expect([b.leased, b.hostsRegistered, b.status.capsules, b.status.queued]).toEqual([0, [], 8, 4]);
    expect(scaleLine(b.status)).toBe('scale capsules 8/8 · hosts sim-host-a:4 sim-host-b:4 · queue 4 · oldest 9.1m / 10m');
  } finally { registry.close(); }
});

test('budget refusal: 0 leased · one L0 card per episode (not per wake)', () => {
  const registry = new WorkerRegistryStore(':memory:', () => new Date(T0));
  try {
    const cards: ScaleL0Card[] = [];
    const items = judgeQueueItems({ queue: [{ cell: 'CELL-X', reason: 'sign', since: '2026-12-01T08:51:00.000Z' }] }, T0, 120_000);
    const refuse = { authorize: () => ({ ok: false as const, reason: 'guardian-budget: over cap' }) };
    const a = scaleDispatchOnce(deps({ registry, nowMs: T0, incoming: () => items, budgetGate: refuse, postCard: (c) => cards.push(c) }));
    const b = scaleDispatchOnce(deps({ registry, nowMs: T0 + 5_000, incoming: () => items, budgetGate: refuse, postCard: (c) => cards.push(c) }));
    expect([a.leased, b.leased, cards.length, cards[0]?.reason, b.status.queued]).toEqual([0, 0, 1, 'guardian-budget: over cap', 1]);
  } finally { registry.close(); }
});

test('the shared door walks past a failed entry node to the dispatch node and still reports the failure', async () => {
  const ran: string[] = [];
  const out = await runAgentBody({ agentId: 'judge-butler', stateRoot: '/nonexistent', body: agent('judge-butler').body, runners: {
    'judge-butler.tick': async () => { ran.push('tick'); throw new Error('tick failed'); },
    'loop-scale-out.dispatch': async ({ agentId }) => { ran.push(`scale:${agentId}`); return { summary: null, text: 'ok' }; },
  } });
  expect(ran).toEqual(['tick', 'scale:judge-butler']);
  expect([out.failed?.message, out.runs.map((r) => `${r.node}:${r.outcome}`)]).toEqual(['tick failed', ['tick:error', 'scale:ok']]);
});
