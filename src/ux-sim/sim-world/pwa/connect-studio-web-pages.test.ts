import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './connect-studio-web-pages';
import type { SimWorldScenarioContext } from '../types';

test('the studio scene builds and serves public pages', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'studio-pages-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/types.ts — world wall-time budget
}, 180_000);

test('the repair proof runs the public studio build and serving path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'studio-pages-repair-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const scene = simWorldScenarios.find(item => item.id === 'GOAL-LAND-REPAIR-66898-PROOF');
    expect(scene).toBeDefined();
    expect(await scene!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/types.ts — world wall-time budget
}, 180_000);
