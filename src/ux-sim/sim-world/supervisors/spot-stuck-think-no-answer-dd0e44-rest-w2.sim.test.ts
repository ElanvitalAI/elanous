import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './spot-stuck-think-no-answer-dd0e44-rest-w2.js';
import { simWorldScenarios as proofScenarios } from './goal-land-repair-61596-proof.js';

test('fresh machine preparation and recovery runs the real scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-w2-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);

test('repair proof exercises fresh machine preparation and recovery', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-w2-proof-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(proofScenarios[0]!.id).toBe('GOAL-LAND-REPAIR-61596-PROOF');
    expect(await proofScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
