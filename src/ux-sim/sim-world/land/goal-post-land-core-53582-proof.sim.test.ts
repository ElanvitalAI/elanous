import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-post-land-core-53582-proof.js';

function context(universeRoot: string): SimWorldScenarioContext {
  return { universeRoot, seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
}

test('public export proof runs with tracked reported paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'post-land-53582-'));
  try {
    expect(await simWorldScenarios[0]!.run(context(root))).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('public export proof fails closed when git cannot read tracked paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'post-land-53582-'));
  const original = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = join(root, 'missing-git-directory');
    const result = await simWorldScenarios[0]!.run(context(root));
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: 'Reported scene and test paths must be tracked' });
  } finally {
    if (original === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = original;
    rmSync(root, { recursive: true, force: true });
  }
});
