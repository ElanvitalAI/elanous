import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { tellUnnamed, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-6BED9D71A10061AF4051-19204-PROOF',
  title: 'Successful test receipt is not filed as a failure',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-30T02:54:00.000Z');
    const reason = "On clean 'origin/main' at '48a3f01e9ddaeafeb59e287f74adf151e71df6d9', ran:\n\nbun test scripts/release-loop/desktop-win-sign-node.test.ts\n\n54 pass\n15 skip\n0 fail\n\nDONE_CONDITION C1 proven The designated proof test passed on clean main; 15 environment-dependent checks were skipped.\n\nCHILD_RESULT FU-MAIN-01B4915D84C124352668 pr=none test-green 48a3f01e9ddaeafeb59e287f74adf151e71df6d9 54 pass 0 fail";
    const batch = (id: string, text: string) => ({ id, host: 'fixture', state: 'harvested', at: now.toISOString(), finishedAt: now.toISOString(), goals: [id], outcomes: [{ goal: id, class: 'agent-fail', reason: text, body: 'subagent', wallMin: 6 }] });
    const ledger = { goals: {}, batches: { green: batch('green', reason), broken: batch('broken', 'signing test failed: timeout') } } as unknown as Ledger;
    const deps = { dir, now, runId: 'proof', ports: {}, policy: { cards: { from: 'FLEET-CONDUCTOR' } } } as unknown as ConductorDeps;
    tellUnnamed(deps, ledger);
    assert.deepEqual(failures(root).map(row => row.line), ['signing test failed: timeout']);
    assert.equal(ledger.batches.green!.outcomes![0]!.inboxCase, undefined);
    tellUnnamed(deps, ledger);
    assert.deepEqual(failures(root).map(row => [row.line, row.count]), [['signing test failed: timeout', 1]]);
    ctx.recorder.event('green-receipt-not-filed', { green: 0, actualFailure: 1 });
    return { ok: true };
  },
}];
