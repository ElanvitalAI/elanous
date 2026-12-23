import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { CONTROLLER_ANCHOR, PLAIN_ARM_ANCHOR, SCENE_ID } from './GOAL-FAIL-STRUCT-7D4199F77D8BC09D574C-3298-PROOF.js';

test('scene GOAL-FAIL-STRUCT-7D4199F77D8BC09D574C-3298-PROOF passes on both engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'train-deadline-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: SCENE_ID, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', SCENE_ID + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);

/** E1 runs the pre-repair behaviour in a fresh subprocess against a mutated COPY of queue.ts (same
 *  directory, so its relative imports resolve; the worktree file itself is never touched): restoring
 *  the drill-only arming removes the plain deadline entirely — the dead run is never aborted, never
 *  force-collected, and the overlapping car never re-boards inside the window. The un-mutated queue.ts
 *  runs first as the baseline (abort → force-collect → re-board), so a harness leak cannot masquerade
 *  as the mutation's effect. Same scene, same 1 s fixture budget, subprocess-isolated module state. */
test('E1: removing the plain arming restores the forever-held busy-files (baseline guards the harness)', () => {
  const wt = resolve(import.meta.dir, '../../../..');
  const queuePath = join(wt, 'src/land-graph/train/queue.ts');
  const mutatedCopy = join(wt, 'src/land-graph/train/.e1-mutated-queue.ts');
  const scenePath = join(wt, 'src/ux-sim/sim-world/supervisors/GOAL-FAIL-STRUCT-7D4199F77D8BC09D574C-3298-PROOF.ts');
  const root = mkdtempSync(join(tmpdir(), 'train-deadline-off-'));
  const runner = join(root, 'runner.ts');
  const probe = (mutatedImport: string) => [
    `import { readFileSync } from 'node:fs';`,
    `const sceneMod = await import(${JSON.stringify(scenePath)});`,
    `const planMod = await import(${JSON.stringify(join(wt, 'src/land-graph/train/plan.js'))});`,
    `const yaml = readFileSync(${JSON.stringify(join(wt, 'graphs/policies/land-train.yaml'))}, 'utf8');`,
    `const live = planMod.parseLandTrainPolicy(yaml);`,
    `const on = planMod.parseLandTrainPolicy(yaml.replace('run_deadline_sec: ' + String(live.intake.runDeadlineSec), 'run_deadline_sec: 1'));`,
    mutatedImport,
    `const counts = (r) => ({ starts: r.order.filter((o) => o.startsWith('start')).length, abort: r.events.filter((e) => e.event === 'train.run-deadline-abort').length, force: r.events.filter((e) => e.event === 'train.run-deadline-force').length, requeues: r.requeues });`,
    `const base = counts(await sceneMod.deadRunScene(on));`,
    `const mut = counts(await sceneMod.deadRunScene(on, { queueMod: mutated }));`,
    `console.log(JSON.stringify({ base, mut }));`,
  ].join('\n');
  const run = (mutatedImport: string) => {
    writeFileSync(runner, probe(mutatedImport));
    const proc = Bun.spawnSync(['bun', 'run', runner], { cwd: wt, stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) throw Error('E1 probe failed: ' + proc.stderr.toString().slice(0, 400));
    return JSON.parse(proc.stdout.toString()) as { base: { starts: number; abort: number; force: number; requeues: number[] }; mut: { starts: number; abort: number; force: number } };
  };
  try {
    const source = readFileSync(queuePath, 'utf8');
    if (!source.includes(CONTROLLER_ANCHOR) || !source.includes(PLAIN_ARM_ANCHOR)) throw Error('E1 mutation anchor missing in queue.ts');
    // Baseline first: the repaired queue aborts, force-collects, and re-boards inside the window.
    const base = run('const mutated = null;').base;
    expect(base.abort).toBe(1);
    expect(base.force).toBe(1);
    expect(base.starts).toBeGreaterThanOrEqual(2);
    // The mutation restores the drill-only arming — the pre-repair forever-hold. The copy exists BEFORE
    // the probe imports it (same directory, so queue.ts's relative imports resolve).
    writeFileSync(mutatedCopy, source.replace(PLAIN_ARM_ANCHOR, 'else if (false) deadline = undefined; // E1: the plain deadline removed (pre-repair)'));
    const mut = run(`const mutated = await import(${JSON.stringify(mutatedCopy)});`).mut;
    expect(mut.abort).toBe(0);
    expect(mut.force).toBe(0);
    expect(mut.starts).toBe(1);
  } finally {
    rmSync(mutatedCopy, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
