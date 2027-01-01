// A real mission command with only the body launch replaced by the sim's live process.
import { Command } from 'commander';
import { registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
const cli = new Command();
registerMissionOutCommand(cli, {
  stateRoot: () => process.env.SIM_STATE_ROOT!,
  startWorker: () => Number(process.env.SIM_LIVE_PID),
  write: text => process.stdout.write(text),
  error: text => process.stderr.write(text),
});
await cli.parseAsync(process.argv);
