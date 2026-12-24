import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit supervisors/GOAL-IMMUNE-MISSION-HANDOFF-ACK-PROOF checks recipient acknowledgement and one rehandoff', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-immune-handoff-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'supervisors/GOAL-IMMUNE-MISSION-HANDOFF-ACK-PROOF',
    seeds: [1], engine: "both",
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-IMMUNE-MISSION-HANDOFF-ACK-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 300_000);

test('IMMUNE-MISSION-HANDOFF-ACK runs its intake, acknowledgement and duplicate-board cases', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-immune-handoff-sealed-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'supervisors/IMMUNE-MISSION-HANDOFF-ACK', seeds: [1], engine: 'both', isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true }, parent,
    publish: () => null, sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['IMMUNE-MISSION-HANDOFF-ACK']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 300_000);
