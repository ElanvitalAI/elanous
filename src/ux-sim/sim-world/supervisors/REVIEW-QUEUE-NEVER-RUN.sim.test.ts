import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REVIEW-QUEUE-NEVER-RUN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('train request waits on unreadable result and locked ledger, then retries', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-queue-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
