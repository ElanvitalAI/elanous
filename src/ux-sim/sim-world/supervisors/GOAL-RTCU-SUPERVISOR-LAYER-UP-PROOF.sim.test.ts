import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { proveLayerUp } from './GOAL-RTCU-SUPERVISOR-LAYER-UP-PROOF.js';

const id = 'GOAL-RTCU-SUPERVISOR-LAYER-UP-PROOF';
test('layer-up proof has a pack scene and pinned green expect row', () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const table = JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'expect/supervisors', `${id}.json`), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
});

for (const mutation of [false, true]) test(`live layer-up proof, mutation=${mutation}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-layer-up-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    // Mutation: disconnect DOM resolution at the real host entry; the same scene must turn RED.
    const outcome = await proveLayerUp(ctx, mutation
      ? options => createNativeComputerUseHost({ ...options, dom: undefined }) : createNativeComputerUseHost);
    expect(outcome.ok).toBe(!mutation);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
