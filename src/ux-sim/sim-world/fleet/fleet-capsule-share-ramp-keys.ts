// FLEET-CAPSULE-SHARE-RAMP-KEYS — capsule_share, subagent_share and the ramp thresholds are ops-value keys; FLEET-LEAD ramps
// capsule_share one rung through the door. Scene (real code · a fake state root per case under ctx.universeRoot):
//  ① the repo registry lists the keys (FLEET-LEAD may write) and the YAML values are the ones main shipped (0.05 · 0 · ladder);
//  ② a ledger value for capsule_share set through the door reaches dispatchPath via the real policy loader;
//  ③ the FLEET-LEAD ramp node reads synthetic conductor harvest rows (capsule/mission ratio 0.3 · 0.65 · 0.9 · unmeasured) and
//     moves capsule_share one rung down · holds · one rung up · holds, writing through the door with the measurement as reason.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCapsuleRamp } from '../../../kit/fleet-conductor/graph-nodes.js';
import { dispatchPath } from '../../../kit/fleet-conductor/execution-yield.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { loadOpsRegistry, resolveOpsValues, resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

const KEY = 'fleet-conductor.yaml#yield.capsule_share';
const NOW = new Date('2026-12-22T12:00:00.000Z');

/** A conductor ledger with one finished mission batch (40 goals · 20 outputs) and one capsule batch (40 goals · `capsuleOut` outputs). */
function seedLedger(dir: string, capsuleOut: number, goals = 40): void {
  const batch = (path: 'mission' | 'capsule', outputs: number) => {
    const goalKinds: Record<string, string> = {}; const produced: Record<string, string> = {};
    for (let i = 0; i < goals; i++) { goalKinds[`${path}-${i}`] = 'implement'; if (i < outputs) produced[`${path}-${i}`] = `pr:${path === 'mission' ? 1000 + i : 2000 + i}`; }
    return { id: `b-${path}`, at: '2026-12-22T10:00:00.000Z', finishedAt: '2026-12-22T11:00:00.000Z', executionPath: path, hostClass: 'local', goalKinds, produced };
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: { 'b-mission': batch('mission', goals / 2), 'b-capsule': batch('capsule', capsuleOut) } }));
}

async function rampCase(root: string, name: string, capsuleOut: number, goals = 40) {
  const stateRoot = join(root, name);
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  seedLedger(dir, capsuleOut, goals);
  resetOpsValuesMemo();
  const policy = loadFleetConductorPolicy(undefined, stateRoot);
  const first = await nodeCapsuleRamp({ dir, now: NOW, policy, runId: 'sim' });
  resetOpsValuesMemo();
  const row = resolveOpsValues(stateRoot).rows.find(r => r.key === KEY) ?? null;
  // the same tick again: one rung per window, never two
  const again = await nodeCapsuleRamp({ dir, now: new Date(NOW.getTime() + 10 * 60_000), policy: loadFleetConductorPolicy(undefined, stateRoot), runId: 'sim' });
  resetOpsValuesMemo();
  const after = resolveOpsValues(stateRoot).rows.find(r => r.key === KEY)?.value ?? null;
  return { move: first.move, to: first.to, reason: String(first.reason), row: row ? { value: row.value, by: row.by, why: row.why } : null, againMove: again.move, after };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-CAPSULE-SHARE-RAMP-KEYS',
    title: 'capsule_share, subagent_share and the ramp thresholds are ops-value keys; FLEET-LEAD ramps capsule_share one rung through the door',
    async run(ctx) {
      ctx.recorder.step('Read the repo registry and the YAML defaults');
      const reg = loadOpsRegistry().reg;
      const keys = ['fleet-conductor.yaml#yield.capsule_share', 'fleet-conductor.yaml#yield.subagent_share',
        'fleet-conductor.yaml#yield.capsule_ramp.raise_ratio', 'fleet-conductor.yaml#yield.capsule_ramp.lower_ratio', 'fleet-conductor.yaml#yield.capsule_ramp.min_goals'];
      const registered = keys.filter(k => reg?.keys.some(r => r.pattern === k));
      const yamlOnly = loadFleetConductorPolicy(undefined, join(ctx.universeRoot, 'empty'));

      ctx.recorder.step('Set capsule_share through the door and dispatch 20 goals');
      const setRoot = join(ctx.universeRoot, 'dispatch');
      const set = await setOpsValue({ key: KEY, value: 0.25, by: 'OP', why: 'sim: dispatch reads the ledger value' }, { stateRoot: setRoot, now: NOW });
      resetOpsValuesMemo();
      const overlaid = loadFleetConductorPolicy(undefined, setRoot);
      const capsules = (y: typeof overlaid.yield) => Array.from({ length: 20 }, (_, n) => dispatchPath('mission', n, y)).filter(p => p === 'capsule').length;

      ctx.recorder.step('FLEET-LEAD ramp node over capsule/mission ratios 0.3 · 0.65 · 0.9 · unmeasured');
      const low = await rampCase(ctx.universeRoot, 'ratio-0.3', 6);       // 6/40 ÷ 20/40 = 0.3
      const mid = await rampCase(ctx.universeRoot, 'ratio-0.65', 13);     // 13/40 ÷ 20/40 = 0.65
      const high = await rampCase(ctx.universeRoot, 'ratio-0.9', 18);     // 18/40 ÷ 20/40 = 0.9
      const thin = await rampCase(ctx.universeRoot, 'unmeasured', 9, 10); // 10 goals each < min_goals 20

      const checks = {
        registered: registered.length === 5,
        fleetLeadWriter: reg?.writers.includes('FLEET-LEAD') === true,
        valuesUnchanged: yamlOnly.yield.capsuleShare === 0.05 && yamlOnly.yield.subagentShare === 0
          && yamlOnly.yield.capsuleRamp.raiseRatio === 0.8 && yamlOnly.yield.capsuleRamp.lowerRatio === 0.5 && yamlOnly.yield.capsuleRamp.minGoals === 20,
        dispatchDefault: capsules(yamlOnly.yield) === 1,
        dispatchReadsLedger: set.ok === true && overlaid.yield.capsuleShare === 0.25 && capsules(overlaid.yield) === 5,
        lowDown: low.move === 'down' && low.to === 0.02 && low.row?.value === 0.02 && low.row.by === 'FLEET-LEAD' && low.reason.includes('ratio 0.3 '),
        midHold: mid.move === 'hold' && mid.row === null && mid.reason.includes('ratio 0.65 '),
        highUp: high.move === 'up' && high.to === 0.1 && high.row?.value === 0.1 && high.row.by === 'FLEET-LEAD' && high.reason.includes('ratio 0.9 ') && high.row.why === high.reason,
        oneRungPerWindow: low.againMove === 'hold' && low.after === 0.02 && high.againMove === 'hold' && high.after === 0.1,
        unmeasuredHold: thin.move === 'hold' && thin.row === null,
      };
      ctx.recorder.event('fleet.capsule-share-ramp', { checks, registered, low, mid, high, thin });
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length
        ? { ok: false, diff: `capsule share ramp checks failed: ${failed.join(', ')} · low=${JSON.stringify(low)} · mid=${JSON.stringify(mid)} · high=${JSON.stringify(high)} · thin=${JSON.stringify(thin)}` }
        : { ok: true };
    },
  },
];
