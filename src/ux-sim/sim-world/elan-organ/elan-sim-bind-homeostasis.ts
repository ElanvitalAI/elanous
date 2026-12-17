import { defaultScenes, runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-BIND-HOMEOSTASIS',
  title: 'Fed auditor diagnoses five synthetic facts and reports unknown for an empty window',
  async run(ctx) {
    const file = defaultScenes('fed-auditor').find(path => path.endsWith('/FED-AUDITOR-HOMEOSTASIS.yaml'));
    if (!file) return simWorldFailure('Fed auditor scene is missing');
    const { receipt, errors } = await runElanSimFile(file, 'fed-auditor', { universeRoot: ctx.universeRoot });
    if (!receipt || receipt.kind !== 'coord-homeostasis.observe' || receipt.verdict !== 'pass') {
      return simWorldFailure(JSON.stringify({ errors, receipt }), 'Fed auditor scene failed');
    }
    const [first, empty] = receipt.ticks;
    for (const tick of receipt.ticks) ctx.recorder.event('fed-auditor.tick', { tick: tick.tick, kpi: tick.kpi, actions: tick.actions });
    if (receipt.ticks.length !== 2 || first?.kpi.name !== 'coord_unhealthy' || first.kpi.value !== 1 || first.kpi.ok !== false ||
        first.actions.length !== 1 || first.actions[0]?.row !== 'prescribe' ||
        !first.events.some(e => e.kind === 'mail' && e.to === 'COS' && e.detail.includes('(4/5)')) ||
        empty?.kpi.value !== null || empty.kpi.ok !== null) {
      return simWorldFailure(JSON.stringify(receipt.ticks), 'Expected four healthy coordinators of five, one prescription, then unknown');
    }
    return { ok: true };
  },
}];
