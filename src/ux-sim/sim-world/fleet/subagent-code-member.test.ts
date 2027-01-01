import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshotFs } from '../../../worker/capsule-snapshot-posix.js';
import { codeMemberScene } from './subagent-code-member.js';
import { runSimWorlds } from '../kernel.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'code-member-'));
  try { await run(root); } finally { snapshotFs.remove(root); }
};
for (const kind of ['early-end', 'on-main', 'on-main-wrong-line', 'child-on-main-changed', 'child-on-main', 'unpushed', 'unpushed-mirror', 'child-unpushed', 'child-blocked', 'child-wrong-receipt', 'child-push-red', 'child-graph', 'child-own-folder', 'never', 'wrong-base', 'hidden-base', 'child-early-end', 'pr-early-end', 'pr-no-change', 'pr-tools-out', 'pr-tools-never', 'ship-early-end', 'push-red', 'push-red-gone', 'push-wrap-late', 'push-wrap-clean', 'push-wrap-never', 'push-wrap-undo', 'push-wrap-mixed', 'push-wrap-pr-fails', 'push-wrap-child', 'push-wrap-child-lost', 'push-wrap-child-lost-broken', 'push-wrap-empty', 'push-wrap-empty-never', 'push-wrap-empty-blocked', 'push-wrap-empty-slow', 'push-wrap-broken', 'push-wrap-broken-file', 'push-wrap-tools-out', 'push-wrap-conflict', 'push-wrap-brain-limit', 'push-wrap-child-dies', 'push-wrap-check', 'push-wrap-check-never', 'push-wrap-child-check', 'push-wrap-moved-check', 'push-wrap-broken-check', 'push-wrap-child-graph-check'] as const) test(`subagent CODE member ${kind}`, () => inRoot(async root => {
  expect(await codeMemberScene(root, kind)).toMatchObject({ ok: true });
}), 60_000);
test('mixed batch placement keeps its writable subagent', () => inRoot(async root => {
  expect(await codeMemberScene(root, 'push-wrap-mixed')).toMatchObject({ placed: { kind: 'subagent', batch: ['member', 'next'], env: { ELANOUS_CAPSULE_BODY_WRAP: 'member' } } });
}));
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CODE-MEMBER-FINISH-PROOF',
    stateRoot: root, runId: 'code-member', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
