import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
test('SimKit supervisors/SHED-KEEPS-ITS-ORDER is green — under the load brake the fleet starts first', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-shed-'));
  const r = await runSimKit({ ref: 'supervisors/SHED-KEEPS-ITS-ORDER', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null }).finally(() => rmSync(parent, { recursive: true, force: true }));
  expect({ why: r.receipt.why, verdict: r.receipt.verdict }).toEqual({ why: [], verdict: 'green' });
}, 120_000);
