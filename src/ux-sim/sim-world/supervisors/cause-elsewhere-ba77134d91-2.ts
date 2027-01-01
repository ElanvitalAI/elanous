import { simWorldScenarios as appScenarios } from '../pwa/apps-log-fix-this.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BA77134D91-2',
  title: 'Repair drafts do not request a try-change or new preview version',
  run: appScenarios[0]!.run,
}];
