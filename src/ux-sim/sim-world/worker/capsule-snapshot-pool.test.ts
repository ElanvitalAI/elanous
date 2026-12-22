import { expect, test } from 'bun:test';
import { runSnapshotScene } from './GOAL-CAPSULE-SNAPSHOT-POOL-V2-PROOF.js';
test.each(['', 'PREEMPT', 'STALE', 'BUDGET'])('snapshot pool real-entry scene %s', async edge => {
  expect(await runSnapshotScene(edge)).toEqual({ ok: true });
}, 30_000);

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { warmMirrorSnapshotSource, snapshotFs } from '../../../worker/capsule-snapshot-posix.js';
import { createSnapshotPool } from '../../../worker/capsule-snapshot-pool.js';

test('warm mirror adapter exports the pinned commit through the predecessor port', async () => {
  const root = mkdtempSync(join(tmpdir(), 'snapshot-git-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: process.env, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    writeFileSync(join(root, 'bun.lock'), 'fixture');
    writeFileSync(join(root, 'source'), 'pinned');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    const sha = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'source'), 'dirty warm checkout');
    const pins: string[] = [];
    const source = warmMirrorSnapshotSource(root, (pin, ready) => { pins.push(pin); return ready(); });
    source.installDependencies = tree => { mkdirSync(join(tree, 'node_modules')); };
    const ref = await createSnapshotPool(source, 'fixture', join(root, 'state')).acquireSnapshot(sha);
    expect(pins).toEqual([sha]);
    expect(readFileSync(join(ref.dir, 'source'), 'utf8')).toBe('pinned');
    await ref.release();
  } finally { snapshotFs.remove(root); }
});
