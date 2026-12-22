import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderContractScene } from './capsule-folder-contract.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-folder-contract-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

for (const kind of ['proof', 'escape'] as const) test(`folder contract holds: ${kind}`, () => inRoot(async root => {
  expect(await folderContractScene(root, kind)).toMatchObject({ ok: true });
}), 60_000);

test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-CAPSULE-FOLDER-CONTRACT-PROOF',
    stateRoot: root, runId: 'capsule-folder-contract', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
