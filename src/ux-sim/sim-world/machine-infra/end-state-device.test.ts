// END-STATE-DEVICE — kernel-free run on both engines, seeds 1–5 (the same code `sim world run machine-infra --engine both` runs).
// Prints one `END-STATE-DEVICE {json}` line per seed × engine (the raw per-target output).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedRows, simWorldScenarios, type TargetRow } from './end-state-device.js';
import { loadSimWorldPack } from '../kernel.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('END-STATE-DEVICE is discovered in the machine-infra pack from its expect shard and is green', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['END-STATE-DEVICE']);
  const pack = loadSimWorldPack('machine-infra', join(import.meta.dir, '../../worlds'));
  expect(pack.scenarios.filter((r) => r.module === 'src/ux-sim/sim-world/machine-infra/end-state-device.ts').map((r) => r.id)).toEqual(['END-STATE-DEVICE']);
  const shard = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/machine-infra/end-state-device.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(Object.entries(shard.entries).map(([k, v]) => `${k}:${v.expect}`)).toEqual(['machine-infra/END-STATE-DEVICE:green']);
});

test('the oracle: seed 1 vs seed 2 move the read fault and the preservation fault to a different kind', () => {
  const one = expectedRows(1); const two = expectedRows(2);
  expect([one['cell-lease/E']!.r1, one['draft-pr/E']!.r1, 'worktree/PF' in one, 'branch/PF' in one]).toEqual(['kept-read-failed', 'proposed', true, false]);
  expect([two['cell-lease/E']!.r1, two['draft-pr/E']!.r1, 'worktree/PF' in two, 'branch/PF' in two]).toEqual(['disposed', 'kept-read-failed', false, true]);
});

for (const engine of ['legacy', 'graph'] as const) {
  test(`END-STATE-DEVICE on ${engine}: seeds 1–5 match the literal oracle`, async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `esd-${engine}-${seed}-`)); roots.push(universeRoot);
      const events: Array<{ k: string; d: { rows: TargetRow[] } }> = [];
      const ctx = { world: 'machine-infra', scenarioId: 'END-STATE-DEVICE', seed, engine, universeRoot,
        recorder: { event: (k: string, d: never) => { events.push({ k, d }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } };
      const outcome = await simWorldScenarios[0]!.run(ctx as never);
      console.log(`END-STATE-DEVICE ${JSON.stringify({ engine, seed, outcome, ...events[0]?.d })}`);
      expect(outcome).toEqual({ ok: true });
      expect(events.map((e) => e.k)).toEqual(['end-state-device:targets']);
      const disposedGit = events[0]!.d.rows.filter((r) => (r.kind === 'worktree' || r.kind === 'branch') && !r.standsEnd).map((r) => `${r.target}:${r.atDoor}`);
      expect(disposedGit).toEqual(seed % 2 === 1
        ? ['branch/E:archive+bundle', 'worktree/C:archive+bundle+patch', 'worktree/E:archive+bundle+patch', 'worktree/PF:archive+bundle+patch']
        : ['branch/E:archive+bundle', 'branch/PF:archive+bundle', 'worktree/C:archive+bundle+patch', 'worktree/E:archive+bundle+patch']);
    }
  }, 300_000);
}
