import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

for (const [ref, id] of [
  ['graph/GRAPH-RTCU-WEAVE-PLAY-NODE', 'GRAPH-RTCU-WEAVE-PLAY-NODE'],
  ['supervisors/GOAL-LAND-REPAIR-48807-PROOF', 'GOAL-LAND-REPAIR-48807-PROOF'],
] as const) test(`the SimKit scene ${ref} is green on both engines`, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'rtcu-weave-play-'));
  try {
    const result = await runSimKit({
      ref, seeds: [1], engine: 'both', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual([id]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

// The disabling mutation runs in a child process: the replay provider is swapped for an echo stub at module load, so
// nothing leaks into other test files of this process.
const MUTANT = `
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
Bun.plugin({ setup(b) { b.onLoad({ filter: /graph-v2\\/play\\/screen-recording\\.ts$/ }, args => ({ loader: 'ts',
  contents: readFileSync(args.path, 'utf8').replace('export function screenActionProvider(', 'function realScreenActionProvider(')
    + '\\nexport function screenActionProvider() { return { inputs: () => 0, async invoke(c) { return { answer: "stub", outputs: [], result: { ok: true, outcome: "done", result: { echo: c.nodeId }, costUsd: 0 } }; } }; }' })); } });
const { simWorldScenarios } = await import(process.argv[1]);
const root = mkdtempSync(join(tmpdir(), 'rtcu-weave-mutant-'));
try {
  const result = await simWorldScenarios[0].run({ world: 'graph', scenarioId: 'GRAPH-RTCU-WEAVE-PLAY-NODE', engine: 'legacy', seed: 1,
    universeRoot: root, random: () => 0, device: () => { throw new Error('Unexpected device'); }, recorder: { event() {} } });
  console.log('MUTANT_RESULT ' + JSON.stringify({ ok: result.ok }));
} finally { rmSync(root, { recursive: true, force: true }); }
`;

test('disabling the recorded-replay provider makes the scene fail', () => {
  const run = Bun.spawnSync(['bun', '-e', MUTANT, join(import.meta.dir, 'RTCU-WEAVE-PLAY-NODE.ts')], { stdout: 'pipe', stderr: 'pipe' });
  const out = run.stdout.toString();
  expect(out, run.stderr.toString()).toContain('MUTANT_RESULT {"ok":false}');
}, 120_000);
