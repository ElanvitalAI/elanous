import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleCheckpointScene } from './subagent-capsule-checkpoint.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-checkpoint-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
for (const kind of ['reclaimed', 'finished', 'last-file'] as const) test(`code capsule checkpoint ${kind}`, () => inRoot(async root => {
  expect(await capsuleCheckpointScene(root, kind)).toMatchObject({ ok: true });
}), 60_000);
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CAPSULE-CHECKPOINT-PROOF',
    stateRoot: root, runId: 'capsule-checkpoint', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
