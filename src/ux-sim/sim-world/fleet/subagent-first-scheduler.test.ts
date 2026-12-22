import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schedulerScene } from './subagent-first-scheduler.js';
for (const edge of ['mixed', 'pressure', 'storm'] as const) test(`subagent-first ${edge}`, async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'scheduler-'));
  try { const result = await schedulerScene(root, edge); expect(result).toMatchObject({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

import { writeFileSync, mkdirSync } from 'node:fs';
import { scheduled } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { ConductorDeps, GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runSimWorlds } from '../kernel.js';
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
