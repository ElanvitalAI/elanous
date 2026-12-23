import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { decideCapacity, type CapRow, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { loadCapacityPolicy } from '../../../kit/gate-desk/live.js';
import { runSpotNode } from '../../../res-graphs/spot-workers.js';

for (const seed of [1, 2, 3, 4, 5]) test(`concurrent lane refusals only credit suitable workers seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-lane-refusal-'));
  const now = new Date('2026-12-16T03:16:00Z');
  const rows: CapRow[] = [];
  for (const i of [-1, 0]) for (const lane of ['test-run', 'review']) {
    const at = new Date(+now + i * 60000).toISOString();
    const req: RequestRow = { v: 1, type: 'request', at, id: `${lane}-${i}`, kind: 'scale-up', lane, slots: 3,
      by: 'GATE-DESK', why: 'queue', ttlMin: 30, expiresAt: new Date(+now + 600000).toISOString(),
      reason: { queued: 58, oldestAgeMin: 104, room: 0, running: 0, estMin: 3, targetMin: 10, needSlots: 3 } };
    const answer = decideCapacity({ rows: [req], nowMs: Date.parse(at), policy: loadCapacityPolicy(), candidates: [], failures: [], leases: [],
      planCapSlots: 27, spend: { estKrw: 0, capKrw: 4200000, usdKrw: 1400 } },
    { requestLease: () => { throw Error('No candidates'); }, releaseLease() {}, card: () => 'unexpected' }).responses[0]!;
    rows.push(req, answer);
  }
  const world = spotWorld(root, { now, deskRows: () => rows });
  try {
    world.setPressure(false);
    const path = await world.walk('guardian-spot-workers');
    expect(path).toContain('launch');
    const workers = world.fleet().workers.filter(w => w.state === 'ready');
    expect(workers.length).toBeGreaterThan(0);
    expect(workers[0]!.roles).toContain('test');
    expect(workers[0]!.roles).not.toContain('review');
    expect(workers[0]!.deskRequestIds).toEqual(['test-run-0']);
    // A fleet persisted by the old launcher can still contain the unrelated ID.
    const fleet = world.fleet();
    for (const worker of fleet.workers.filter(w => w.state === 'ready')) worker.deskRequestIds = ['test-run-0', 'review-0'];
    writeFileSync(join(world.root, 'spot-workers/fleet.json'), JSON.stringify(fleet));
    await runSpotNode('report', world.deps(), ['report']);
    const report = JSON.parse(readFileSync(join(world.root, 'spot-workers/last.json'), 'utf8')).escalations;
    expect(report.map((r: { purpose: string; verdict: string }) => [r.purpose, r.verdict])).toEqual([
      ['lane:test-run', 'supplied'], ['lane:review', 'supply-failed'],
    ]);
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('supervisors/GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF.yaml'), 'utf8')).toContain('id: GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-cap-refusal-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-CAPACITY-REFUSAL-ESCALATE-PROOF', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
