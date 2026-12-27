// Diagnostic of the outstanding U1 defect, not a fail-closed acceptance test.
// This pins the observed behavior so it must be updated when the defect is repaired.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue, syncSnapshot } from './door.js';
import { opsCachePath, opsNumber, resetOpsValuesMemo, snapshotState, withOpsValues } from './reader.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/OPS-VALUES-MONEY-KEYS.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

const key = 'vm-budget.yaml#monthly_cap_krw';

test('U1 diagnostic: money consumer ignores stale, edited and missing snapshot and falls back to YAML without a ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'money-u1-'));
  const empty = join(root, 'empty');
  const stateRoot = join(root, 'ledger');
  const write = (value: number) => setOpsValue({ key, value, by: 'CROWN', why: 'CEO «synthetic budget»' }, { stateRoot });
  try {
    expect(opsNumber(key, empty)).toBe(5600000);
    expect(withOpsValues('vm-budget.yaml', { monthly_cap_krw: 200000000 }, { stateRoot: empty })).toEqual({ monthly_cap_krw: 100000000 });
    syncSnapshot({ stateRoot });
    expect((await write(2800000)).ok).toBe(true);
    const cache = opsCachePath(stateRoot);
    const oldSnapshot = readFileSync(cache, 'utf8');
    expect((await write(3000000)).ok).toBe(true);
    writeFileSync(cache, oldSnapshot);
    expect(snapshotState(stateRoot, 2)).toMatch(/^stale /);
    expect(opsNumber(key, stateRoot)).toBe(3000000);
    expect(withOpsValues('vm-budget.yaml', { monthly_cap_krw: 200000000 }, { stateRoot })).toEqual({ monthly_cap_krw: 3000000 });
    writeFileSync(cache, oldSnapshot.replace('2800000', '9999999'));
    expect(snapshotState(stateRoot, 2)).toMatch(/^edited /);
    expect(opsNumber(key, stateRoot)).toBe(3000000);
    expect(withOpsValues('vm-budget.yaml', { monthly_cap_krw: 200000000 }, { stateRoot })).toEqual({ monthly_cap_krw: 3000000 });
    rmSync(cache);
    expect(snapshotState(stateRoot, 2)).toBe('absent');
    expect(opsNumber(key, stateRoot)).toBe(3000000);
    expect(withOpsValues('vm-budget.yaml', { monthly_cap_krw: 200000000 }, { stateRoot })).toEqual({ monthly_cap_krw: 3000000 });
  } finally {
    resetOpsValuesMemo();
    rmSync(root, { recursive: true, force: true });
  }
});

test('U1 diagnostic: existing snapshot scene reports status rather than consumer refusal', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'money-u1-scene-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const scene = simWorldScenarios[0]!;
    const ctx = {
      world: 'supervisors', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect((await scene.run(ctx)).ok).toBe(true);
    const snapshot = (events.find(event => event.name === 'ops-values-money-keys.verified')?.data as { snapshot: unknown }).snapshot;
    expect(snapshot).toEqual({
      matched: 'matches rev 1',
      stale: 'stale (rev 1 ≠ ledger 2) — eln ops-value sync',
      edited: 'edited (checksum mismatch) — eln ops-value sync',
      absent: 'absent',
    });
  } finally {
    resetOpsValuesMemo();
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
