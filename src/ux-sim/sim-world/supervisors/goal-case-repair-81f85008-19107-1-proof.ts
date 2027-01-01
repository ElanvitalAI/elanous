// Run the existing synthetic PTY scenario through the real ACP entry point.
import { simWorldScenarios as terminalScenarios } from '../nexus/TERMINAL-OUTPUT-BATCH.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-81F85008-19107-1-PROOF',
  title: 'ACP resize flushes terminal output for all attached sessions',
  async run(ctx) {
    const scenario = terminalScenarios.find((entry) => entry.id === 'TERMINAL-OUTPUT-BATCH');
    if (!scenario) return simWorldFailure('terminal output batch scenario missing', 'terminal output batch scenario missing');
    return await scenario.run(ctx);
  },
}];
