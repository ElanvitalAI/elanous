// Controlled refusal exercises the real SimKit admission and receipt path.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { runSimKit } from '../../simkit/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-2831B2CD-22190-1-PROOF',
  title: 'Slot refusal detail survives in SimKit receipts',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'refusal-proof');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'sim-world-fixture.yaml'), 'schema: 1\nworld: fixture\nscenarios:\n  - id: REFUSED\n    module: src/ux-sim/sim-world/supervisors/goal-case-repair-2831b2cd-22190-1-proof.ts\n    typeCheck: true\n');
    const policy = { ...loadTscRadiusPolicy().slots, dir: join(root, 'slots') };
    const ports = fileSlotPorts(policy, () => {}, true);
    ports.lock = () => false;
    let ran = false;
    const result = await runSimKit({ ref: 'fixture/REFUSED', packRoot: root, parent: root, seeds: [1], engine: 'legacy', isolate: 'inline',
      isolationDeps: { lockParent: root, portFree: async () => true }, sourceHead: null,
      typeCheckSlot: { policy, ports, waitMs: 0 },
      runWorlds: async () => { ran = true; throw new Error('refused scene ran'); },
    });
    const row = result.receipt.runs[0];
    const disk = result.receiptPath && JSON.parse(readFileSync(result.receiptPath, 'utf8'));
    const expected = 'not measured: no room for a type check: no-free-slot: ledger lock busy';
    ctx.recorder.event('refused-slot', { ran, row, verdict: result.receipt.verdict });
    if (ran || row?.status !== 'not-measured' || row.ok !== false || row.firstDiff !== expected ||
        result.receipt.verdict !== 'not-measured' || disk?.runs?.[0]?.firstDiff !== expected || disk?.verdict !== 'not-measured')
      return simWorldFailure(`refusal detail or status lost: ${JSON.stringify({ ran, row, verdict: result.receipt.verdict, disk: disk?.runs?.[0] })}`);
    return { ok: true };
  },
}];
