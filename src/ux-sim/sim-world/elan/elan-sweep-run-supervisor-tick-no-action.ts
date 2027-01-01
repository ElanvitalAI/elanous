import { reproduceRunSupervisorTickNoAction } from '../../elan-sim/scenes/run-supervisor/tick-no-action.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-RUN-SUPERVISOR-TICK-NO-ACTION',
  title: 'Run supervisor historical idle patrol defect',
  async run(ctx) {
    const error = await reproduceRunSupervisorTickNoAction(ctx.universeRoot);
    return error ? simWorldFailure(error) : { ok: true };
  },
}];
