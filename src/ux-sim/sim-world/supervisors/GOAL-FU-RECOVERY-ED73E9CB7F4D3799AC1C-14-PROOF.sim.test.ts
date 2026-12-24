import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { MUTATION, ORGAN_HIT, seedWatcherState, TICK_T0 } from './GOAL-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14-PROOF.js';

test('scene GOAL-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14-PROOF passes on both engines', async () => {
  const only = 'GOAL-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'organ-stale-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', only.toLowerCase() + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);

/** E1 runs the gate removal in a fresh subprocess against a patched COPY of live.ts (same directory, so its
 *  relative imports resolve; the worktree file itself is never touched): with the registry gate gone the
 *  never-operated organ is accused again — the x15 informational drop returns. */
test('E1: removing the registry gate re-accuses the never-operated organ', () => {
  const wt = resolve(import.meta.dir, '../../../..');
  const root = mkdtempSync(join(tmpdir(), 'organ-stale-off-'));
  const livePath = join(wt, 'src/kit/director-catch/live.ts');
  const mutatedCopy = join(wt, 'src/kit/director-catch/.e1-mutated-live.ts');
  const runner = join(root, 'runner.ts');
  try {
    const source = readFileSync(livePath, 'utf8');
    if (!source.includes(MUTATION)) throw Error('E1 mutation anchor missing in live.ts');
    writeFileSync(mutatedCopy, source.replace(MUTATION, 'const operated = true;'));
    const script = [
      `const { catchTick } = await import(${JSON.stringify(mutatedCopy)});`,
      `const { seedWatcherState, TICK_T0 } = await import(${JSON.stringify(join(wt, 'src/ux-sim/sim-world/supervisors/GOAL-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14-PROOF.ts'))});`,
      `seedWatcherState(${JSON.stringify(root)}, TICK_T0);`,
      `const io = { git: () => ({ status: 1, stdout: '', stderr: 'sim' }), door: () => ({ rc: 1, out: 'sim' }), snapshot: null, hosts: () => [], decisions: [], surgery: { wake: () => true, value: () => true, repair: () => 'sim' } };`,
      `const r = catchTick(${JSON.stringify(root)}, TICK_T0 + 20 * 60_000, io);`,
      `console.log(JSON.stringify({ active: r.result.active }));`,
    ].join('\n');
    writeFileSync(runner, script);
    const proc = Bun.spawnSync(['bun', 'run', runner], { cwd: wt, stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) throw Error('E1 mutation runner failed: ' + proc.stderr.toString().slice(0, 400));
    const seen = JSON.parse(proc.stdout.toString()) as { active: string[] };
    expect(seen.active.includes(ORGAN_HIT)).toBe(true);
  } finally {
    rmSync(mutatedCopy, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
