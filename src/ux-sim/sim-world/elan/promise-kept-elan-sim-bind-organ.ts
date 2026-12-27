import { defaultScenes, runElanSimFile } from '../../elan-sim/run.js';
import { simWorldScenarios as baseline } from '../elan-organ/elan-sim-bind-organ.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-ELAN-SIM-BIND-ORGAN',
  title: 'The shipped organ scene completes three units and saves one dissolution memory',
  async run(ctx) {
    // The same file and entry used by `sim elan organ:event-prep --scene ...`.
    const sceneFile = defaultScenes('organ:event-prep').find(file => file.endsWith('/ELAN-SIM-BIND-ORGAN.yaml') || file.endsWith('\\ELAN-SIM-BIND-ORGAN.yaml'));
    if (!sceneFile) return { ok: false, diff: 'Missing ELAN-SIM-BIND-ORGAN scene' };
    const result = await runElanSimFile(sceneFile, 'organ:event-prep', { universeRoot: ctx.universeRoot });
    const receipt = result.receipt;
    if (!receipt) return { ok: false, diff: `Expected organ receipt; observed ${result.errors.join('; ')}` };
    const rows = receipt.ticks.flatMap(t => t.events);
    const observed = {
      kind: receipt.kind,
      verdict: receipt.verdict,
      joined: rows.filter(e => e.kind === 'acted' && e.row === 'member.joined').length,
      completed: rows.filter(e => e.kind === 'acted' && e.row === 'node.done').length,
      aggregated: rows.filter(e => e.kind === 'acted' && e.row === 'aggregate').length,
      dissolved: rows.filter(e => e.kind === 'acted' && e.row === 'organ.dissolved').length,
      memory: rows.filter(e => e.kind === 'acted' && e.row === 'memory.saved').length,
      unitsDone: receipt.ticks.find(t => t.judgement === 'memory.saved')?.kpi.value ?? null,
      failures: receipt.expect.filter(e => !e.pass).map(e => e.why),
      reason: receipt.reason,
    };
    ctx.recorder.event('promise-kept.organ', observed);
    if (observed.kind !== 'organTick' || observed.verdict !== 'pass' || observed.joined !== 4
      || observed.completed !== 3 || observed.aggregated !== 1 || observed.dissolved !== 1
      || observed.memory !== 1 || observed.unitsDone !== 3) {
      return { ok: false, diff: `Expected organTick pass, joined 4, done 3, aggregate 1, dissolve 1, memory 1, unitsDone 3; observed ${JSON.stringify(observed)}` };
    }
    // Preserve every check and both inputs of the original scenario, including zero members.
    return baseline[0]!.run(ctx);
  },
}];
