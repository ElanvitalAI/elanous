import { runRtcuElanSupervisor } from '../elan/rtcu-elan-supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-ELAN-ORGAN-SUPERVISOR',
  title: 'Computer-use supervision stops unsafe runs in the elan organ',
  run: runRtcuElanSupervisor,
}];
