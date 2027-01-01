import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { verifyConductorRecovery } from './GOAL-FU-MAIN-58A1CB9C1740BBCC59CC-PROOF.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-FU-MAIN-58A1CB9C1740BBCC59CC-PROOF';

test('recovery proof is registered and runs through the real world kernel', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed: 1, stateRoot: root, runId: 'recovery-proof', expectBaseFile: null, isolate: 'sandbox' });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      if (row.actual !== 'pass') throw new Error(readFileSync(join(row.dir, 'events.jsonl'), 'utf8') || JSON.stringify(row));
      expect(row).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
    }
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

test('recovery proof can be repeated in independent fleet roots', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-repeat-'));
  try {
    expect(await verifyConductorRecovery(join(root, 'first'))).toEqual({ host: 'second', pr: 321 });
    expect(await verifyConductorRecovery(join(root, 'second'))).toEqual({ host: 'second', pr: 321 });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('failed recovery capsule is placed again and harvested with an open PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try {
    expect(await verifyConductorRecovery(root)).toEqual({ host: 'second', pr: 321 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recovery proof passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-world-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'GOAL-FU-MAIN-58A1CB9C1740BBCC59CC-PROOF';
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60000);
