// Evidence for HQ-MOVE-GRAPH-V2. No real hosts or credentials are contacted.
import { join } from 'node:path';
import { runHqMoveGraph, type HqMovePorts } from '../../../hq/promote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MOVE-GRAPH-V2',
  title: 'HQ move graph enforces guardian supervision, safe handback and rollback',
  async run(ctx) {
    const calls: string[] = [];
    const ports: HqMovePorts = {
      preflight: () => { calls.push('preflight'); return { ok: true, measurement: 'fake preflight: linux source; darwin destination' }; },
      finalSync: () => { calls.push('sync'); return { ok: true, measurement: 'fake sync' }; },
      leaseSwitch: () => { calls.push('lease'); return { ok: true, measurement: 'fake lease' }; },
      promoteServices: () => { calls.push('services'); return { ok: true, measurement: 'fake services' }; },
      verify: () => { calls.push('verify'); return { ok: true, measurement: 'fake verify' }; },
      reconcileDevices: () => ({ ok: true, measurement: 'Synthetic device reconciliation' }),
      rollback: () => { calls.push('rollback'); return { ok: true, measurement: 'fake rollback' }; },
    };
    const run = await runHqMoveGraph({ to: 'sim-destination', direction: 'handback', dryRun: true,
      runsRoot: join(ctx.universeRoot, 'runs'), ports });
    ctx.recorder.event('hq-move.preview', { path: run.path, receipts: run.receipts, calls, dryRun: run.dryRun });

    // These literals describe required evidence, not values inferred from the current graph.
    // A node name alone cannot establish the richer operational result; a future implementation
    // must extend the scenario to inspect its real receipts and fake-device state before green.
    const ids = run.receipts.map((receipt) => receipt.nodeId);
    const checks: Array<[string, boolean]> = [
      ['no GUARDIAN supervisor receipt', ids.includes('guardian-supervision')],
      ['no OP move decision receipt', ids.includes('op-move-decision')],
      ['no approval receipt for irreversible changes', ids.includes('irreversible-approval')],
      ['no headquarters declaration receipt', ids.includes('read-hq-declaration')],
      ['no full freeze receipt', ids.includes('freeze-local-loops')],
      ['no state realpath placement receipt', ids.includes('place-state-realpath')],
      ['no service verification receipt', ids.includes('verify-services')],
      ['no hand tracking receipt', ids.includes('track-hands')],
      ['no OAuth receipt', ids.includes('oauth')],
      ['no C7 verification receipt', ids.includes('c7-verification')],
      ['no dream arbiter event receipt', ids.includes('dream-arbiter-event')],
    ];
    for (const [name, passed] of checks) ctx.recorder.event('hq-move.requirement', { name, passed });
    const first = checks.find(([, passed]) => !passed);
    if (first) return { ok: false, diff: first[0], reason: first[0] };
    // A dry-run and node names do not prove 14 gap cases or an approved real handback.
    return { ok: false, diff: '14 gap outcomes and approved handback are not evidenced', reason: '14 gap outcomes and approved handback are not evidenced' };
  },
}];
