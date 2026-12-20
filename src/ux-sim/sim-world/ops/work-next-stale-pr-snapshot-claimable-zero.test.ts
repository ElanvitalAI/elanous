import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './work-next-stale-pr-snapshot-claimable-zero.js';

test('work next snapshot freshness and failure boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'work-next-snapshot-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
