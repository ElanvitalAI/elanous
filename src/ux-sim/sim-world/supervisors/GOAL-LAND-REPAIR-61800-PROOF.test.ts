import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-61800-PROOF.js';

test('repair proof runs the strict and post-land paths without scratch files', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-61800-'));
  const events: string[] = [];
  const ctx = { universeRoot, recorder: { event(name: string) { events.push(name); } } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContain('strict-gitrun');
    expect(events).toContain('ordinary-main-land');
    expect(readdirSync(universeRoot)).toEqual([]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);
