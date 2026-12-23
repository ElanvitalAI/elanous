import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
test('SimKit fleet/UNREADABLE-IS-NOT-ZERO is green — a cap or a switch that cannot be read stops no launch', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-unread-'));
  const r = await runSimKit({ ref: 'fleet/UNREADABLE-IS-NOT-ZERO', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null }).finally(() => rmSync(parent, { recursive: true, force: true }));
  expect({ why: r.receipt.why, verdict: r.receipt.verdict }).toEqual({ why: [], verdict: 'green' });
}, 120_000);
