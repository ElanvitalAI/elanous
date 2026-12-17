import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// LAND-TRAIN-REVIEW-CWD-1: a land-train review child runs with LAND_TRAIN_REPO as its cwd.
// The review loop resolves the waiting head's trainRepo (the train checkout named by
// LAND_TRAIN_REPO / dispatchTrainReview's trainRepo) and spawns `self review` with
// cwd = that checkout root — this pins the wiring through the production live deps.
import { liveReviewLoopDeps } from './review-loop-kind.js';
import type { BodyEnv } from '../registry.js';

describe('LAND-TRAIN-REVIEW-CWD-1 · review child cwd', () => {
  test('a land-train review child runs with LAND_TRAIN_REPO as its cwd', () => {
    const root = mkdtempSync(join(tmpdir(), 'land-train-review-cwd-'));
    try {
      const trainRepo = join(root, 'train-repo');
      execFileSync('git', ['init', '-q', trainRepo]);
      execFileSync('git', ['-C', trainRepo, 'remote', 'add', 'origin', 'https://github.com/acme/train-repo.git']);

      const spawned: { cwd?: string; env: Record<string, string | undefined> }[] = [];
      const env = { card: { id: 'review-loop', address: 'OP' }, stateRoot: root } as unknown as BodyEnv;
      const deps = liveReviewLoopDeps(env, {
        slotRoot: root,
        now: () => 0,
        spawnReview: (_args, opts) => {
          spawned.push({ cwd: opts.cwd, env: opts.env });
          return { pid: 4321, unref: () => undefined };
        },
        resolveRepo: () => ({ root: null, slug: null }),
      });

      const r = deps.start(44246, 'a'.repeat(40), 'grok', join(root, 'log.txt'), { trainRepo });
      expect(r.ok).toBe(true);
      expect(spawned.length).toBe(1);
      expect(spawned[0]!.cwd).toBe(trainRepo);
      // the checkout's origin names the repository even when the launcher supplied no GH_REPO
      expect(spawned[0]!.env.GH_REPO).toBe('acme/train-repo');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('without a train repo the spawn keeps the default cwd (no fabricated checkout)', () => {
    const root = mkdtempSync(join(tmpdir(), 'land-train-review-cwd-'));
    try {
      const spawned: { cwd?: string }[] = [];
      const env = { card: { id: 'review-loop', address: 'OP' }, stateRoot: root } as unknown as BodyEnv;
      const deps = liveReviewLoopDeps(env, {
        slotRoot: root,
        now: () => 0,
        spawnReview: (_args, opts) => { spawned.push({ cwd: opts.cwd }); return { pid: 4322, unref: () => undefined }; },
        resolveRepo: () => ({ root: null, slug: null }),
      });

      const r = deps.start(1, 'b'.repeat(40), 'grok', join(root, 'log.txt'));
      expect(r.ok).toBe(true);
      expect(spawned.length).toBe(1);
      expect(spawned[0]!.cwd).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
