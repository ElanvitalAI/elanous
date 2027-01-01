import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-MAIN-TYPES-700C8FBF0FD1-PROOF';

test('merged fixture proof runs both checks through the simulator', async () => {
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-main-types-700c8fbf0fd1-proof.json', 'utf8'));
  expect(table.entries[`supervisors/${id}`].productFiles).toEqual(['apps/desktop/src/first-run-win-native.ts']);
  const stateRoot = mkdtempSync(join(tmpdir(), 'merged-fixture-proof-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'merged-fixture-proof', worldId: 'supervisors', only: id, seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.expected, row.actual, row.verdict])).toEqual([['green', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);

test('merged fixture proof records both reader and main-type receipts', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'merged-fixture-receipt-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'merged-fixture-receipt', worldId: 'supervisors', only: id, seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    const row = result.scenarios[0]!;
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { kind: string }).map(event => event.kind);
    expect(events).toEqual([
      'product.read', 'git.bundle', 'product.read', 'fixtures.typecheck', 'main-types.product-type',
      'main-types.typecheck', 'main-types.typecheck', 'main-types.typecheck', 'main-types.typecheck', 'main-types.typecheck', 'simkit.metric',
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
