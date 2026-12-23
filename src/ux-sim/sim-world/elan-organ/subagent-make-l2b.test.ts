import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { cases, exerciseMakeL2b } from './subagent-make-l2b.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';

for (const which of cases) test(`SUBAGENT-VERB-MAKE-L2B port ${which}`, async () => {
  await exerciseMakeL2b(which);
});

test('L2b fails closed when the CoW predecessor is not bound', async () => {
  const driver = createSubagentFleetDriver({ spawn() { throw new Error('unscoped spawn'); }, steer: () => '', abort: () => false });
  const policy = loadWorkerFleetPolicy();
  await expect(driver.spawn({ goal: 'Make with tests', owner: 'fixture', params: { isolationLevel: 'L2b' } },
    policy.drivers.subagent!, () => {}, policy)).rejects.toThrow('blocked=needs CAPSULE-COW-OVERLAY-PATCH');
});

test('SUBAGENT-VERB-MAKE-L2B port scenes have pinned SimKit outcomes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'l2b-sim-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    for (const which of cases) {
      const out = await runSimWorldPackInProcess({ world: 'elan-organ', packRoot,
        only: `SUBAGENT-MAKE-L2B-PORT-${which.toUpperCase()}`, seed: 1, engine: 'both',
        expectFile: join(packRoot, 'expect/elan-organ/subagent-make-l2b.json'), expectBaseFile: null,
        runDir: join(root, which) });
      expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
