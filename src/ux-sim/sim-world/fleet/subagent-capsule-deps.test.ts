import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleDepsScene, depsCases, hostDepsPreserved } from './subagent-capsule-deps.js';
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
test('host dependency check requires expected files for the active Bun version and rejects empty node_modules', () => inRoot(async root => {
  expect(hostDepsPreserved(root, 'moved', '1.5.0')).toBe(false);
  expect(hostDepsPreserved(root, 'dep', '1.5.0')).toBe(false);
  mkdirSync(join(root, 'node_modules', 'moved'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'moved', 'index.js'), 'original');
  expect(hostDepsPreserved(root, 'moved', '1.5.0')).toBe(true);
  expect(hostDepsPreserved(root, 'moved', '1.4.2')).toBe(false);
  mkdirSync(join(root, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'dep', 'index.js'), 'original');
  expect(hostDepsPreserved(root, 'moved', '1.4.2')).toBe(true);
  writeFileSync(join(root, 'node_modules', 'moved', 'index.js'), 'tampered');
  expect(hostDepsPreserved(root, 'moved', '1.5.0')).toBe(false);
}));
