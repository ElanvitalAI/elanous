import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './review-reads-local-git.js';
import type { SimWorldScenarioContext } from '../types.js';

test('judge/REVIEW-READS-LOCAL-GIT', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-local-git-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
