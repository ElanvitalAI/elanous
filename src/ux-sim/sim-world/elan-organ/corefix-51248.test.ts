import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './corefix-51248.js';

test('landing audit keeps unanswered work, throttles probes and recovers only on real answers', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'landing-audit-doors-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
