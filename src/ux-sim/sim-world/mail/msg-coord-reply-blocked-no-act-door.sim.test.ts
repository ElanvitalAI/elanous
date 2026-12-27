import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './msg-coord-reply-blocked-no-act-door.js';

test('mail/MSG-COORD-REPLY-BLOCKED-NO-ACT-DOOR', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'coord-reply-'));
  try {
    const recorder = { event: () => {} };
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
