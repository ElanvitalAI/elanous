import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { checkedRatchetOutput, mainApiScenarios, simWorldScenarios } from './GOAL-MAIN-RED-361F95E1972A-PROOF.js';

test('the repaired main ratchet is green and its removed repair is red', async () => {
  const id = 'GOAL-MAIN-RED-361F95E1972A-PROOF';
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors', `${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const table = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors', `${id}.json`), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(table.entries?.[`supervisors/${id}`]?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-proof-'));
  const events: unknown[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (_kind: string, data: unknown) => events.push(data) }, random: () => 0.5,
      device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
    expect(events).toEqual([{
      current: '6 pass / 0 fail', removedRepair: '3 pass / 3 fail',
      failure: "ReferenceError: Cannot access 'ROUTE_PURPOSES' before initialization",
    }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);

test('ratchet rejects process errors and nonzero exits even with passing-looking output', () => {
  const failed = spawnSync(process.execPath, ['-e', "console.log('6 pass\\n0 fail'); process.exit(1)"], { encoding: 'utf8' });
  expect(() => checkedRatchetOutput(failed, 0)).toThrow('unexpected status');
  expect(checkedRatchetOutput(failed, 1)).toContain('6 pass');
  const missing = spawnSync('/no-such-ratchet-executable', [], { encoding: 'utf8' });
  expect(() => checkedRatchetOutput(missing, 0)).toThrow();
});

test('real load-order ratchet goes red when its repair is removed', async () => {
  const simWorldScenarios = mainApiScenarios;
  const id = 'GOAL-MAIN-RED-361F95E1972A-PROOF';
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors', `${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const table = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors', `${id}.json`), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-proof-test-'));
  const events: unknown[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (_kind: string, data: unknown) => events.push(data) }, random: () => 0.5,
      device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ current: '6 pass / 0 fail', removedRepair: '1 pass / 5 fail' }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
