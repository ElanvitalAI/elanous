import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeMemberScene } from './subagent-code-member.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'code-member-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
for (const kind of ['early-end', 'unpushed', 'child-unpushed', 'child-blocked', 'child-wrong-receipt', 'child-push-red', 'child-graph', 'child-own-folder', 'never', 'wrong-base', 'hidden-base', 'child-early-end', 'pr-early-end', 'pr-no-change', 'pr-tools-out', 'pr-tools-never', 'ship-early-end', 'push-red', 'push-red-gone', 'push-wrap-late', 'push-wrap-clean', 'push-wrap-never', 'push-wrap-pr-fails', 'push-wrap-child', 'push-wrap-child-lost'] as const) test(`subagent CODE member ${kind}`, () => inRoot(async root => {
  expect(await codeMemberScene(root, kind)).toMatchObject({ ok: true });
}), 60_000);
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CODE-MEMBER-FINISH-PROOF',
    stateRoot: root, runId: 'code-member', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
