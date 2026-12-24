import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schedulerScene } from './subagent-first-scheduler.js';
for (const edge of ['mixed', 'pressure', 'storm'] as const) test(`subagent-first ${edge}`, async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'scheduler-'));
  try {
    const result = await schedulerScene(root, edge);
    expect(result).toMatchObject({ ok: true });
    if (edge !== 'pressure') expect(result.redRow).toMatchObject({ isolationLevel: 'L2b', attempts: 0, status: 'autopsy', cls: 'unclassified', wait: { code: 'cause-unnamed' } });
  }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

import { writeFileSync, mkdirSync } from 'node:fs';
import { scheduled } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { ConductorDeps, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runSimWorlds } from '../kernel.js';
import { nodePlace, readLedger, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
test('placement keeps declared size and risk tags alongside main scheduler rules', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'scheduler-floor-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  try {
    expect(await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: root })).toMatchObject({ ok: true });
    expect(await setOpsValue({ key: 'capsule-isolation.yaml#scheduler.heavy_share', value: 1, by: 'OP', why: 'Synthetic exploration' }, { stateRoot: root })).toMatchObject({ ok: true });
    const policy = loadFleetConductorPolicy();
    const goal = { id: 'declared-large', title: 'declared-large', done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at: '2026-12-22T00:00:00.000Z', attempts: 0, triedHosts: [], goal: 'Change src/example.ts and test src/example.test.ts', isolationTags: ['verb:make', 'size:large'] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));
    const d = { dir, runId: 'floor-proof', now: new Date(goal.at), policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, subagentShare: 1, subagentCodeMax: 1000, subagentHostMax: 1000, subagentBrainMax: 1000, subagentBatchMax: 32 } }, subagentAsked: () => true, ports: { hosts: () => ['synthetic-host'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 16384, freeRamMb: 16384, cpus: 16 }), accountPin: () => ({ account: null, why: 'synthetic' }), launch: () => ({ ok: true, detail: 'synthetic' }) } } as unknown as ConductorDeps;
    nodePlace(d);
    expect(readLedger(d).goals[goal.id]).toMatchObject({ status: 'placed', isolationLevel: 'L2b', isolationTags: ['size:large', 'verb:make'] });
    expect(scheduled(d, { ...goal, isolationLevel: 'L3', isolationTags: ['verb:make', 'risk:security4'] } as GoalRow).level).toBe('L3');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('heavy make exploration follows measured success without relaxing hard requirements', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'scheduler-heavy-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  try {
    expect(await setOpsValue({ key: 'capsule-isolation.yaml#scheduler.heavy_share', value: 0.3, by: 'OP', why: 'Synthetic heavy share' }, { stateRoot: root })).toMatchObject({ ok: true });
    // The ceiling is closed until HQ writes it: without the row no writing work goes to a subagent, whatever the share says.
    const closed = { dir, policy: { yield: { subagentShare: 1 }, board: { kinds: [] } } } as unknown as ConductorDeps;
    expect(scheduled(closed, { id: 'heavy-0', isolationTags: ['verb:make'] } as unknown as GoalRow).level).toBe('L3');
    expect(await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: root })).toMatchObject({ ok: true });
    const d = { dir, policy: { yield: { subagentShare: 1 }, board: { kinds: [] } } } as unknown as ConductorDeps;
    const count = (risk?: string) => Array.from({ length: 100 }, (_, i) => scheduled(d, { id: `heavy-${i}`,
      isolationTags: ['verb:make', 'size:large', ...(risk ? [risk] : [])] } as unknown as GoalRow)).filter(r => r.level !== 'L3').length;
    expect(count()).toBeGreaterThanOrEqual(25); expect(count()).toBeLessThanOrEqual(35);
    expect(count('risk:security4')).toBe(0); expect(count('risk:host-env')).toBe(0);
    for (const [usable, min, max] of [['pr:1', 60, 70], [null, 10, 20]] as const) {
      writeFileSync(join(dir, 'scheduler-ledger.json'), JSON.stringify({ samples: { one: { tags: ['size:large'], body: 'subagent', usable } }, proposals: [] }));
      expect(count()).toBeGreaterThanOrEqual(min); expect(count()).toBeLessThanOrEqual(max);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('registered scheduler proof passes both SimKit engines', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'scheduler-pack-'));
  try { const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-CAPSULE-SUBAGENT-FIRST-SCHEDULER-PROOF',
    stateRoot: root, runId: 'scheduler-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
