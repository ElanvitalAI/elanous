import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotCases, snapshotToolsScene } from './subagent-snapshot-tools.js';
import { snapshotFs } from '../../../worker/capsule-snapshot-posix.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-tools-'));
  try { await run(root); } finally { snapshotFs.remove(root); }
};
for (const name of snapshotCases) test(`snapshot tools ${name}`, () => inRoot(async root => {
  expect(await snapshotToolsScene(root, name)).toMatchObject({ ok: true });
}), 60_000);
test('mutation: without the live snapshot port the proof is RED', () => inRoot(async root => {
  expect(await snapshotToolsScene(root, 'live', true)).toMatchObject({ ok: false, states: ['refused', 'refused'] });
}), 60_000);
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CAPSULE-SNAPSHOT-TOOLS-PROOF',
    stateRoot: root, runId: 'snapshot-tools', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
for (const only of ['SUBAGENT-VERB-VERIFY-L1', 'PROMISE-KEPT-SUBAGENT-VERB-VERIFY-L1']) {
  test(`enterprise ${only} retains both review proofs`, () => inRoot(async root => {
    const result = await runSimWorlds({ worldId: 'enterprise', seed: 1, engine: 'both', only,
      stateRoot: root, runId: 'review-proofs', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => ({ verdict: s.verdict, reason: s.observedReason, diff: s.diffFirstLine }))).toEqual([
      { verdict: 'pass', reason: null, diff: null }, { verdict: 'pass', reason: null, diff: null },
    ]);
  }), 90_000);
}
