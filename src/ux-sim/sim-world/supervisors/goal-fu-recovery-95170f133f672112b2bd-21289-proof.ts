import { buildMachineSetupPlan } from '../../../cli/machine-setup-plan.js';
import { applyMachineWslProfile } from '../../../cli/machine-wsl-setup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-95170F133F672112B2BD-21289-PROOF',
  title: 'WSL developer engine plan includes the Compose plugin',
  async run(ctx) {
    const plan = buildMachineSetupPlan({ profile: 'developer', platform: 'wsl' });
    const calls: string[] = [];
    const result = applyMachineWslProfile({ plan, distribution: 'Ubuntu', user: 'elanous', run: (command, args) => {
      const call = [command, ...args].join(' ');
      calls.push(call);
      if (call.includes('command -v docker') || call.includes('command -v k3d')) return { status: 44 };
      if (command === 'schtasks.exe' && args[0] === '/Query') return { status: 1, stdout: 'ERROR: cannot find task' };
      return { status: 0 };
    } });
    const install = calls.find(call => call.includes('apt-get install') && call.includes('docker-ce'));
    if (!result.applied || result.failures.length || !install?.includes('docker-compose-plugin')) {
      return { ok: false, reason: 'WSL Docker install did not include Compose', diff: JSON.stringify({ result, install }) };
    }
    ctx.recorder.event('wsl-compose-package', { installed: true });
    return { ok: true };
  },
}];
