import { simWorldScenarios as appScenarios } from '../pwa/apps-log-fix-this.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BA77134D91',
  title: 'Repair drafts reference owner logs',
  run: appScenarios[0]!.run,
}];
