import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
test('SimKit fleet/FLEET-SHIP-ON-ITS-OWN-ROUND ships finished work while refill continues', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-short-pr-'));
  const r = await runSimKit({ ref: 'fleet/FLEET-SHIP-ON-ITS-OWN-ROUND', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null }).finally(() => rmSync(parent, { recursive: true, force: true }));
  expect({ why: r.receipt.why, verdict: r.receipt.verdict }).toEqual({ why: [], verdict: 'green' });
}, 60_000);
