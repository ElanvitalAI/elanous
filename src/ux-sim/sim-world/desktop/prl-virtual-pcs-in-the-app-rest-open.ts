// Partial evidence: the real Windows screen entry propagates the discovery failure to the app.
import { readGuests } from '../../../rtcu/multi-os/guests.js';
import { measureWindowsScreen } from '../../../rtcu/multi-os/windows-screen.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRL-VIRTUAL-PCS-IN-THE-APP-REST-OPEN',
  title: 'Virtual PC discovery reports missing Parallels',
  async run(ctx) {
    const report = readGuests({ run: () => ({ status: null, stdout: '', stderr: 'spawn prlctl ENOENT' }),
      license: () => null, freeMb: () => null, ours: () => false, signedIn: () => null });
    const result = await measureWindowsScreen({ report, run: () => { throw new Error('must not query a missing guest'); } });
    ctx.recorder.event('virtual-pc.missing-parallels', { result });
    if (result.measured !== false || result.reason !== 'Parallels is not installed or its command is unavailable. Install Parallels Desktop and enable its command-line tools, then try again.') {
      return simWorldFailure('missing Parallels was not explained', JSON.stringify(result));
    }
    return { ok: true };
  },
}];
