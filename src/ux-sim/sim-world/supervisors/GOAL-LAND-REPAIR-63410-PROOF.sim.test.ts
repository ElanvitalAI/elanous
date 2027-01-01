import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63410-PROOF.js';

test('live talk repair scene exercises the page and daemon with a real refusal', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-63410-PROOF.yaml'), 'utf8')).toContain('id: GOAL-LAND-REPAIR-63410-PROOF');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-63410-PROOF.json'), 'utf8'));
  expect(expected.entries['supervisors/GOAL-LAND-REPAIR-63410-PROOF'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-live-repair-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const context = { universeRoot, recorder: { event: (type: string, data: unknown) => events.push({ type, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(events).toEqual([{ type: 'live-eyes.names-and-refusal', data: { opened: true, name: true, privateExcluded: true, refused: true, explained: true } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 15_000);
