import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchProofScene } from './b9-launch-proof-reads-main.js';
import { capsuleBaseSyncPolicy } from '../../../worker/fleet-child-harness-worktree.js';

test('batch launch checks the pinned main, not the old checkout', () => {
  const root = mkdtempSync(join(tmpdir(), 'launch-proof-main-'));
  try { expect(launchProofScene(root)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, capsuleBaseSyncPolicy().timeoutMs);

test('batch child overrides inherited state provenance and universe markers', () => {
  const root = mkdtempSync(join(tmpdir(), 'launch-proof-env-'));
  const oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const oldHead = process.env.ELANOUS_UNIVERSE_HEAD_SHA;
  const oldPatch = process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  try {
    process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
    process.env.ELANOUS_UNIVERSE_HEAD_SHA = 'inherited-head';
    process.env.ELANOUS_UNIVERSE_PATCH_HASH = 'inherited-patch';
    expect(launchProofScene(root)).toEqual({ ok: true });
  } finally {
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    if (oldHead === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA; else process.env.ELANOUS_UNIVERSE_HEAD_SHA = oldHead;
    if (oldPatch === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH; else process.env.ELANOUS_UNIVERSE_PATCH_HASH = oldPatch;
    rmSync(root, { recursive: true, force: true });
  }
}, capsuleBaseSyncPolicy().timeoutMs);
