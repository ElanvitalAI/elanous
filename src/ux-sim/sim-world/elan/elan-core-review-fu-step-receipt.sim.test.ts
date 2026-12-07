import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const parent = mkdtempSync(join(tmpdir(), 'simkit-step-receipt-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

test('HQ step receipt scenario rejects unsigned, changed and replayed evidence', async () => {
  const run = await runSimKit({
    ref: 'elan/elan-core-review-fu-step-receipt', seeds: [1], isolate: 'inline', parent, publish: () => null, sourceHead: null,
    // This scene never binds a socket. Keep SimKit's lock and filesystem isolation inside the test root.
    isolationDeps: { lockParent: parent, portFree: async () => true },
  });
  expect(run.receipt.scenes).toEqual(['ELAN-CORE-REVIEW-FU-STEP-RECEIPT']);
  expect({ verdict: run.receipt.verdict, why: run.receipt.why, events: run.receipt.events }).toEqual({ verdict: 'green', why: [], events: [] });
}, 120_000);
