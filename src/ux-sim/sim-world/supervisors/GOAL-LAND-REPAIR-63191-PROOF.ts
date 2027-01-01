import { Command } from 'commander';
import { registerPlaybookCommands } from '../../../cli/playbook-cli.js';
import { simWorldScenarios as pairScenarios } from '../desktop/PLAYBOOK-ONE-RUN-BOTH-SYSTEMS.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63191-PROOF',
  title: 'One playbook runs on both systems without displacing the all-playbooks route',
  async run(ctx) {
    const cli = new Command();
    registerPlaybookCommands(cli, { root: ctx.universeRoot });
    try {
      await cli.parseAsync(['playbook', 'run', 'no-such-playbook', '--both', '--commit', 'abcdef123'], { from: 'user' });
      return simWorldFailure('Missing playbook was accepted');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('unknown playbook: no-such-playbook')) {
        return simWorldFailure(`Single-playbook route not reached: ${String(error)}`);
      }
    }
    const all = new Command();
    registerPlaybookCommands(all, { root: ctx.universeRoot });
    try {
      await all.parseAsync(['playbook', 'run', '--all', '--both', '--commit', 'abcdef123'], { from: 'user' });
      return simWorldFailure('Invalid all-playbooks options were accepted');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('use --all --both without a recipe or single-run options')) {
        return simWorldFailure(`All-playbooks route not preserved: ${String(error)}`);
      }
    }
    return pairScenarios[0]!.run(ctx);
  },
}];
