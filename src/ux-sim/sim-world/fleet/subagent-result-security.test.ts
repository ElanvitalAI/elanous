import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { subagentResultScene, type ResultCase } from './subagent-result-security.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'result-security-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
const cases: ResultCase[] = ['allowed', 'shell-edit', 'renamed-away', 'untracked-file', 'own-push', 'hook-skipped', 'newer-main', 'newer-main-relative', 'newer-main-edited',
  'older-main', 'older-main-edited', 'older-main-merge-only', 'older-main-ref-moved', 'older-main-grafted', 'older-main-shallowed', 'older-main-no-fork', 'policy-unreadable', 'hq-ship'];
for (const kind of cases) test(`subagent result: ${kind}`, () => inRoot(async root => {
  expect(await subagentResultScene(root, kind)).toMatchObject({ ok: true });
}), 60_000);
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-RESULT-SECURITY-PROOF',
    stateRoot: root, runId: 'result-security', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 120_000);
