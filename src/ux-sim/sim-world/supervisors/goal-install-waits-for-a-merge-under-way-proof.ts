// Drive the rail door with a real kernel merge lock and a simulated clock/install device.
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { tryAdvisoryFileLock } from '../../../storage/advisory-file-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-INSTALL-WAITS-FOR-A-MERGE-UNDER-WAY-PROOF',
  title: 'Rail install waits for an ongoing train merge',
  async run(ctx) {
    for (const mode of ['release', 'timeout', 'dead'] as const) {
      const root = join(ctx.universeRoot, mode);
      const lock = join(root, 'land-graph', 'land.lk');
      const release = tryAdvisoryFileLock(lock);
      if (!release) return simWorldFailure('lock', 'could not hold merge lock');
      if (mode === 'dead') release(); // the lock file remains after its holder exits
      let time = 0; let installedAt = -1; const lines: string[] = [];
      const rc = await railLedgerRun(['fake-install'], {
        stateRoot: root, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'simulation' },
        out: () => {}, err: line => lines.push(line), now: () => new Date(time),
        sleep: async ms => { time += ms; if (mode === 'release') release(); },
        spawn: () => { installedAt = time; return 0; },
      }, { pin: 'a'.repeat(40) });
      release();
      if (rc !== 0) return simWorldFailure('rail-exit', `${mode}: ${rc} ${lines.join(' | ')}`);
      if (mode === 'release' && (installedAt <= 0 || installedAt >= 30000)) return simWorldFailure('wait-for-release', `installed at ${installedAt}`);
      if (mode === 'timeout' && (installedAt !== 30000 || lines.filter(l => l === 'rail run: merge wait limit reached; proceeding with install').length !== 1)) return simWorldFailure('wait-limit', `installed at ${installedAt}; ${lines.join(' | ')}`);
      if (mode === 'dead' && installedAt !== 0) return simWorldFailure('dead-mark', `installed at ${installedAt}`);
    }
    ctx.recorder.event('merge-wait', { checked: true });
    return { ok: true };
  },
}];
