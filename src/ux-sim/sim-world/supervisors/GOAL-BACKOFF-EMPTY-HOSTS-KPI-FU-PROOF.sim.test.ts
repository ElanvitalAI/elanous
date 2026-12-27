import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF.js';

test('supervisors/GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF.yaml'), 'utf8')).toContain('id: GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-BACKOFF-EMPTY-HOSTS-KPI-FU-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'backoff-empty-hosts-'));
  const events: Record<string, unknown>[] = [];
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event: (_k: string, d: Record<string, unknown>) => events.push(d) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => Object.keys(e).length > 0)).toEqual([true, true]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
