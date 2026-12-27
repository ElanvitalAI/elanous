import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './corefix-50605.js';

test('timeout and diagnostic flow through the shipped pregate job', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-50605-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
