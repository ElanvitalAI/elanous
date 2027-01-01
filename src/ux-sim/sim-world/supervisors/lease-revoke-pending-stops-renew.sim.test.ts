import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './lease-revoke-pending-stops-renew.js';

test('pending revoke retries and alerts guardian after expiry', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'lease-pending-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
