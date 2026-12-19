import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type { SimWorldScenario } from '../types.js';

const run = promisify(execFile);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45562-PROOF',
  title: 'The OP organ tab remains federated and ledger failures stay unknown on the real els entrypoint',
  async run(ctx) {
    const proof = resolve(import.meta.dir, '../elan-organ/op-elan-view-tabs-proof.ts');
    const { stdout } = await run(process.execPath, [proof]);
    const green = stdout.trim() === 'OP-ELAN-VIEW-2 GREEN: els ls · federation · organ tab · missing-ledger fixture';
    ctx.recorder.event('op.organ_view_federation', { green });
    return green ? { ok: true } : { ok: false, reason: 'OP organ view entrypoint proof did not finish green', diff: stdout };
  },
}];
