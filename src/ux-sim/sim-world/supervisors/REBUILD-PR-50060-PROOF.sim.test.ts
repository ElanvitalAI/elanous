import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './REBUILD-PR-50060-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('PR 50060 proof exercises the desk pass room boundary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-pr-50060-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
