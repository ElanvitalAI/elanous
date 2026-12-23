import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit fleet/FLEET-READY-GOAL-IN-REFILL is green across 5 seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-ready-goal-'));
  const r = await runSimKit({
    ref: 'fleet/FLEET-READY-GOAL-IN-REFILL',
    seeds: [1, 2, 3, 4, 5],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  }).finally(() => rmSync(parent, { recursive: true, force: true }));
  expect({ why: r.receipt.why, verdict: r.receipt.verdict }).toEqual({ why: [], verdict: 'green' });
}, 60_000);
