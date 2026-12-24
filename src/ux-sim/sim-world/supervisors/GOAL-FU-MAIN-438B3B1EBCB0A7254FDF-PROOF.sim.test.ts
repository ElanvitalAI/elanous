import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-438B3B1EBCB0A7254FDF-PROOF.js';

const id = 'GOAL-FU-MAIN-438B3B1EBCB0A7254FDF-PROOF';

test('registered recovery proof exercises the named test and synthetic conductor', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const table = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-438b-proof-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['reported-test', 'synthetic-replacement-and-harvest']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 150_000);
