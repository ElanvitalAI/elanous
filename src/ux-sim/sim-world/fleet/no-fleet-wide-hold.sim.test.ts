import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
test('SimKit fleet/NO-FLEET-WIDE-HOLD is green — failures are named and never stop the other launches', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-nohold-'));
  const r = await runSimKit({ ref: 'fleet/NO-FLEET-WIDE-HOLD', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null }).finally(() => rmSync(parent, { recursive: true, force: true }));
  expect({ why: r.receipt.why, verdict: r.receipt.verdict }).toEqual({ why: [], verdict: 'green' });
}, 120_000);
