import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { simWorldScenarios as hostScenarios } from './host-literal-count-metric-rest-c2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62239-PROOF',
  title: 'Retired host measurements and their operating value reach',
  async run(ctx) {
    const row = readOpsRegistry('graphs/policies/ops-values.yaml').keys.find(
      value => value.pattern === 'fleet-spot-kpi.yaml#retired_host_selections_max',
    );
    if (row?.reach !== 'headquarters') return simWorldFailure('retired host selection limit must declare headquarters reach');
    return hostScenarios[0]!.run(ctx);
  },
}];
