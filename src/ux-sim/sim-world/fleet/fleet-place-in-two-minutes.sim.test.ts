import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
test('SimKit fleet/FLEET-PLACE-IN-TWO-MINUTES is green — a freed seat is filled during a conductor run', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-place-two-'));
  const r = await runSimKit({ ref: 'fleet/FLEET-PLACE-IN-TWO-MINUTES', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null }).finally(() => rmSync(parent, { recursive: true, force: true }));
  expect({ why: r.receipt.why, verdict: r.receipt.verdict }).toEqual({ why: [], verdict: 'green' });
}, 60_000);
