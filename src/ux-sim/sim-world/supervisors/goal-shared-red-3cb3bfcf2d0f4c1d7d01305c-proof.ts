import { countOpenFds, classifyFdDelta } from '../simkit/atelier-relay-socket-40.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-3CB3BFCF2D0F4C1D7D01305C-PROOF',
  title: 'Windows handle count probe',
  async run(ctx) {
    const calls: unknown[] = [];
    const measured = countOpenFds({
      platform: 'win32', env: {},
      execFileSync: (file, args, options) => {
        calls.push({ file, args, timeout: options.timeout, windowsHide: options.windowsHide });
        return '312\r\n';
      },
    });
    const expected = [{
      file: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
      args: ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${process.pid}).HandleCount`],
      // source: src/ux-sim/sim-world/simkit/atelier-relay-socket-40.ts
      timeout: 5000, windowsHide: true,
    }];
    if (measured !== 312 || JSON.stringify(calls) !== JSON.stringify(expected)) {
      return simWorldFailure(`measurement=${measured} calls=${JSON.stringify(calls)}`, 'Windows current-process probe failed');
    }
    const failed = countOpenFds({ platform: 'win32', env: {}, execFileSync: () => { throw new Error('timeout'); } });
    const empty = countOpenFds({ platform: 'win32', env: {}, execFileSync: () => '' });
    const broken = countOpenFds({ platform: 'win32', env: {}, execFileSync: () => 'unknown' });
    const zero = countOpenFds({ platform: 'win32', env: {}, execFileSync: () => '0' });
    if (failed !== null || empty !== null || broken !== null || zero !== 0 ||
        classifyFdDelta(failed, failed, null).verdict !== 'unmeasured') {
      return simWorldFailure('failure, invalid output, or zero was misclassified');
    }
    ctx.recorder.event('handle-count.probe', { measured, failed, empty, broken, zero });
    return { ok: true };
  },
}];
