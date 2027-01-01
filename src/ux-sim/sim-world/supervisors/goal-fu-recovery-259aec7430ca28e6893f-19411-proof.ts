// A green test receipt was filed as a fleet:outcome failure. Exercise the real inbox writer.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { tellUnnamed, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-259AEC7430CA28E6893F-19411-PROOF',
  title: 'Green test receipts are not fleet failures',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-30T05:30:00.000Z');
    const reason = "No changes were needed. On clean 'origin/main' at 'ce58dbd839eaf69d5b01aabbd21e0f9c84bb0fb8', each file passed when run alone:\n\n- 'bun test src/ux-sim/sim-world/supervisors/supply-kpi-pickable-per-idle.sim.test.ts' — '1 pass', '0 fail'.\n- 'bun test src/ux-sim/sim-world/fleet/capsule-harvest-repair.test.ts' — '2 pass', '0 fail'.\n\nDONE_CONDITION C1 proven The named test passed alone on clean main; its existing checks were unchanged.\nDONE_CONDITION C2 proven The named test passed alone on clean main; its existing checks were unchanged.\nCHILD_RESULT MAIN-RED-CAUSE-1225-17 pr=none test-green ce58dbd839eaf69d5b01aabbd21e0f9c84bb0fb8 3 pass 0 fail";
    const ledger = { goals: {}, batches: { b: { id: 'b', host: 'spot', state: 'harvested', at: now.toISOString(), finishedAt: now.toISOString(), goals: ['MAIN-RED-CAUSE-1225-17', 'REAL-FAIL'], outcomes: [
      { goal: 'MAIN-RED-CAUSE-1225-17', class: 'agent-fail', reason, body: 'subagent', wallMin: 6 },
      { goal: 'REAL-FAIL', class: 'agent-fail', reason: 'A real test failed', body: 'subagent', wallMin: 6 },
    ] } } } as unknown as Ledger;
    const deps = { dir, now, runId: ctx.scenarioId, ports: {}, policy: { cards: { from: 'FLEET-CONDUCTOR' } } } as unknown as ConductorDeps;
    tellUnnamed(deps, ledger);
    tellUnnamed(deps, ledger);
    const rows = failures(ctx.universeRoot);
    const observed = rows.map(row => [row.ref, row.line, row.count]);
    ctx.recorder.event('fleet-outcome-receipt', { observed });
    if (JSON.stringify(observed) !== JSON.stringify([['fleet:outcome', 'A real test failed', 1]])) {
      return simWorldFailure('fleet-outcome-receipt', `expected only one real failure, observed ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
