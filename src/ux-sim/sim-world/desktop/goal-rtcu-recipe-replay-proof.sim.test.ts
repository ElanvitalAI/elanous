import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-rtcu-recipe-replay-proof.js';
import { runSimKit } from '../../simkit/run.js';

test('registered proof scene: model once, then zero model calls; mismatches re-plan; wrong-target clicks 0', async () => {
  const root = join(import.meta.dir, '../../../..');
  const [scene] = simWorldScenarios;
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/goal-rtcu-recipe-replay-proof.yaml'), 'utf8')).toContain(`id: ${scene!.id}`);
  const home = mkdtempSync(join(tmpdir(), 'rtcu-recipe-'));
  const checks: Array<{ name: string; pass: boolean }> = [];
  try {
    const result = await scene!.run({ universeRoot: home, seed: 1, random: () => 0,
      recorder: { event: (_: string, data: { name: string; pass: boolean }) => checks.push(data) } } as never);
    expect(checks.filter(c => !c.pass)).toEqual([]);
    expect(checks.map(c => c.name)).toEqual(expect.arrayContaining([
      'runs 2 and 3 replay the recipe with zero model calls',
      'a renamed target stops the replay and re-plans the rest (not needs-human)',
      'a failed final check re-plans, clicks no done step again and fails',
      'a re-plan whose prefix is not the done steps runs nothing (no done step clicked twice)',
      'a re-plan from the current screen runs its tail: Next, then the irreversible Delete after confirmation',
      'a re-plan that starts on a done target still on screen runs nothing (File not clicked again)',
      'wrong-target clicks across the scene = 0',
    ]));
    expect(result).toEqual({ ok: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('registered SimKit proof runs all three seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-rtcu-recipe-'));
  try {
    const result = await runSimKit({ ref: 'desktop/GOAL-RTCU-RECIPE-REPLAY-PROOF', seeds: [1, 2, 3], engine: 'legacy',
      isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000);
