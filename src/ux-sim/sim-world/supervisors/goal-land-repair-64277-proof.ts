import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import type { SimWorldScenario } from '../types.js';

const modulePath = `./promise-kept-nexus-port-${DEFAULT_NEXUS_HTTP_PORT}-probe-rest-c2.js`;
const { simWorldScenarios: original } = await import(modulePath);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64277-PROOF',
  title: 'Remote hand fallback observations survive the current main',
  run: ctx => original[0]!.run(ctx),
}];
