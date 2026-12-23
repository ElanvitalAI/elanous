import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleCheckpointScene } from './subagent-capsule-checkpoint.js';
import { runSimWorlds } from '../kernel.js';
import { loadSpotCheckpointPolicy, readNoticeFile, spotCheckpointPolicyPath, startCapsuleCheckpointer } from '../../../worker/spot-checkpoint.js';

const inRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-checkpoint-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};
for (const kind of ['reclaimed', 'finished', 'last-file', 'aws-address', 'no-copy', 'tool-lives'] as const) test(`code capsule checkpoint ${kind}`, () => inRoot(async root => {
  expect(await capsuleCheckpointScene(root, kind)).toMatchObject({ ok: true });
}), 60_000);
test('the proof is registered in both SimKit engines', () => inRoot(async root => {
  const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: 'GOAL-SUBAGENT-CAPSULE-CHECKPOINT-PROOF',
    stateRoot: root, runId: 'capsule-checkpoint', expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
}), 60_000);
test('a server that a cloud can take back saves each minute, and an old notice is not one', () => inRoot(async root => {
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd())).capsule, noticeFile = join(root, 'spot/notice.json');
  const policy = { ...shipped, interruption: { ...shipped.interruption, noticeFile } };
  const cadence = () => { const ms: number[] = []; startCapsuleCheckpointer({ policy, snapshot: () => ({ ref: null, head: null, line: '' }), poll: async () => null, emit: () => {}, timers: { every: n => { ms.push(n); return () => {}; } } }); return ms[0]! / 60_000; };
  expect(cadence()).toBe(shipped.everyMin);
  mkdirSync(join(root, 'spot'));
  expect(cadence()).toBe(1);
  const said = (min: number) => { writeFileSync(noticeFile, JSON.stringify({ goneBy: new Date(Date.now() + min * 60_000).toISOString() })); return readNoticeFile(policy.interruption)?.action ?? null; };
  expect([said(0.5), said(-60)]).toEqual(['terminate', null]);
}));
