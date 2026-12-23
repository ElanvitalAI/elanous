import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { id } from './run-doctor-super-elan-proof.js';

for (const scenario of ['RUN-DOCTOR-SUPER-ELAN', id, 'GOAL-RUN-DOCTOR-R2-R4-ON-48623-PROOF', 'GOAL-LAND-REPAIR-48623-PROOF']) test(scenario, async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-'));
  try {
    const { receipt } = await runSimKit({ ref: `supervisors/${scenario}`, seeds: [1], isolate: 'inline', parent: root,
      isolationDeps: { lockParent: root, portFree: async () => true }, publish: () => null, sourceHead: null });
    if (receipt.verdict !== 'green' || receipt.totals.pass !== 1) throw new Error(JSON.stringify(receipt.runs));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
