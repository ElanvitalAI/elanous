import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './COREFIX-47985.js';
import type { SimWorldScenarioContext } from '../types.js';

test('ledger lock, memory wait, SSH and desk retry use the shipped offload path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-47985-test-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
