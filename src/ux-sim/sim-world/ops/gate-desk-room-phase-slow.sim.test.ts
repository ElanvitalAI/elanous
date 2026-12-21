import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './gate-desk-room-phase-slow.js';

test('ops/GATE-DESK-ROOM-PHASE-SLOW-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'room-phase-'));
  const recorder = { step() {}, event(kind: string, data: unknown) { console.log(kind, data); } };
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
