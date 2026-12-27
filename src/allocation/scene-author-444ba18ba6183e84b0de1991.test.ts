import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { functionBody, readRegistry } from '../../scripts/ratchets/llm-curve-door.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

const cell = 'ALLOCATOR-CURVE-BOUNDARY';

test('a selector name and unused curve parameters cannot satisfy the door ratchet', () => {
  const { door } = readRegistry();
  const disabled = functionBody(`export function splitByPace(input: { payerCurve?: Function; grokCurve?: number }) {
    return input;
}`, 'splitByPace');
  expect(disabled).not.toBeNull();
  expect(door.test(disabled!)).toBe(false);
});

test('allocator curve boundary and fallback pass on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), cell));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: cell,
      stateRoot: root, runId: cell, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(({ scenario, engine, verdict }) => [scenario, engine, verdict])).toEqual([
      [cell, 'legacy', 'pass'],
      [cell, 'graph', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
