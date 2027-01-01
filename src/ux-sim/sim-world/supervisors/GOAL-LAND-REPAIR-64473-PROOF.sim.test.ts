import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-64473-PROOF.js';

test('image checklist runs the bake and worker readiness path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'image-checklist-proof-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events.map(event => event.kind)).toEqual(['bake-pass', 'bake-reject', 'worker-checklist']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
// source: #64473
}, 120_000);
