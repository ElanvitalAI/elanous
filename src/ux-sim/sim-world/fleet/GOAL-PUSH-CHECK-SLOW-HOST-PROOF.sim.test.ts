import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit fleet/GOAL-PUSH-CHECK-SLOW-HOST-PROOF is green — slow push and no-memory typecheck reach PR, red check fails', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-push-slow-'));
  const r = await runSimKit({
    ref: 'fleet/GOAL-PUSH-CHECK-SLOW-HOST-PROOF',
    seeds: [1],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  }).finally(() => rmSync(parent, { recursive: true, force: true }));
  expect({ why: r.receipt.why, verdict: r.receipt.verdict }).toEqual({ why: [], verdict: 'green' });
}, 60_000);
