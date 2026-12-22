import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { unionCodeFaultScene } from './union-code-faults.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'union-code-faults-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

for (const kind of ['late-duplicate', 'patch-conflict', 'two-heads'] as const) {
  test(`union code fault: ${kind}`, () => inRoot(async root => {
    expect(unionCodeFaultScene(root, kind)).toMatchObject({ ok: true });
  }), 60_000);
}

test('the proofs are registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'elan-organ', seed: 1, engine: 'both', only: 'GOAL-UNION-CODE-FAULTS-LATE-DUPLICATE-PROOF',
    stateRoot: root, runId: 'union-code-faults', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
