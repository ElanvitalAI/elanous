// JUDGE-SCALE-OUT-WIRE sim scenes under bun test (seeds 1–5 × legacy/graph labels · a seeded random per run) — the pack rows in
// sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, butlerAgent } from './judge-scale-out.js';
import { KIND_RUNNERS, runAgentBody } from '../../../loop-agent/v3/kind-runners.js';
import { judgeQueueItems, scaleDispatchOnce } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';

test('actual butler graph dispatches 60 signable queue rows across remote hosts', async () => {
  const now = Date.parse('2026-12-01T09:00:00.000Z');
  const registry = new WorkerRegistryStore(':memory:', () => new Date(now));
  const root = mkdtempSync(join(tmpdir(), 'judge-scale-sim-'));
  try {
    const agent = butlerAgent();
    const snapshot = { queue: Array.from({ length: 60 }, (_, i) => ({
      cell: `CELL-${i}`, reason: 'signable', since: '2026-12-01T08:49:00.000Z',
    })) };
    const home = join(root, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify(snapshot));
    const incoming = judgeQueueItems(snapshot, now, 120_000);
    const walk = await runAgentBody({ agentId: 'judge-butler', stateRoot: root, nowMs: now, body: agent.body, runners: {
      ...KIND_RUNNERS,
      'risk-report.respond': async () => ({ summary: null, text: 'risk' }),
      'judge-butler.tick': async () => ({ summary: null, text: 'tick' }),
      'loop-scale-out.dispatch': async () => {
        const result = scaleDispatchOnce({ agent, registry, nowMs: now, incoming: () => incoming,
          hosts: () => [{ name: 'sim-host-a', healthy: true, freeSlots: 4 }, { name: 'sim-host-b', healthy: true, freeSlots: 4 }],
          budgetGate: { authorize: () => ({ ok: true }) }, supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {} });
        return { summary: result, text: 'scale' };
      },
    } });
    const scale = walk.runs.find(r => r.kind === 'loop-scale-out.dispatch')?.summary as { leased: number; status: { queued: number; byHost: Record<string, number> } };
    expect(walk.failed).toBeNull();
    expect([incoming.length, scale.leased, scale.status.queued, scale.status.byHost]).toEqual([60, 8, 52, { 'sim-host-a': 4, 'sim-host-b': 4 }]);
  } finally { registry.close(); rmSync(root, { recursive: true, force: true }); }
});

test('burst with a dead capsule recovers without duplicate signatures', async () => {
  const scene = simWorldScenarios.find(s => s.id === 'JSO-BURST-CURVE')!;
  const events: Array<{ peakParallel: number; peakByHost: Record<string, number>; ageCurveMin: number[] }> = [];
  const ctx = { random: seeded(1), recorder: { event: (_name: string, value: typeof events[number]) => events.push(value) } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(events[0]!.peakParallel).toBeLessThanOrEqual(8);
  expect(Object.values(events[0]!.peakByHost).every(n => n <= 4)).toBe(true);
  expect(Math.max(...events[0]!.ageCurveMin)).toBeLessThanOrEqual(10);
  expect(events[0]!.ageCurveMin.at(-1)).toBe(0);
});

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const GREEN = ['JSO-BURST-CURVE', 'JSO-REMOTE-4HOST', 'JSO-BUDGET-GATE', 'JSO-LEASE-FENCE', 'JSO-SCALE-DOWN-FLAP', 'JSO-REVIEW-CAP', 'JSO-ESTIMATE-ERROR',
  'RSO-REVIEW-BURST', 'RSO-REVIEWER-FAILOVER', 'RSO-REMOTE-SPREAD', 'RSO-BUDGET-GATE', 'RSO-SUPPLY-SWITCH', 'JSO-TICK-FAIL-DISPATCH', 'RSO-TICK-FAIL-DISPATCH'];

test('the scene lists are literal', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(GREEN);
});

for (const id of GREEN) {
  test(`${id} · seeds 1–5 × legacy/graph green`, async () => {
    const scene = simWorldScenarios.find((s) => s.id === id)!;
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const ctx = { world: 'supervisors', scenarioId: id, seed, engine, universeRoot: '/nonexistent', recorder: { event: () => {} },
        random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)), device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green', 'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green']);
  }, 60_000);
}
