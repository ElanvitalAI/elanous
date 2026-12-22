import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-IMMUNE-FAILURE-INBOX-ONE-DOOR-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisors/GOAL-IMMUNE-FAILURE-INBOX-ONE-DOOR-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-one-door-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
