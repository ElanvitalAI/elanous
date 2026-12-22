import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleDepsScene, depsCases } from './subagent-capsule-deps.js';
import { snapshotFs } from '../../../worker/capsule-snapshot-posix.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-deps-'));
  try { await run(root); } finally { snapshotFs.remove(root); }
};
for (const name of depsCases) test(`capsule dependencies ${name}`, () => inRoot(async root => {
  expect(await capsuleDepsScene(root, name)).toMatchObject({ ok: true });
}), 60_000);
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CAPSULE-L2-DEPS-PROOF',
    stateRoot: root, runId: 'capsule-deps', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
