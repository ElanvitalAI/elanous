import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { simWorldScenarios } from './REBUILD-PR-49834-PROOF.js';

test('PR #49834 rebuild proof: tagged arm64 carrier and Windows receipt boundaries', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-pr-49834-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 49834,
      recorder: { event() {} }, } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, loadSimKitPolicy().run.wallBudgetMs);
