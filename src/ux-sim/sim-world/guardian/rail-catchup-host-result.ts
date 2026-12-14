import { join } from 'node:path';
import { runRail } from './rail-hosts-scenes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-CATCHUP-HOST-RESULT',
  title: "Report the selected host's rail result and propagate subset failures",
  async run(ctx) {
    const blocked = runRail(join(ctx.universeRoot, 'blocked'), {
      operation: 'catchup', host: 'sim-new-spot', remoteInstallExit: 41, wrapperExit: 0,
    }).observed;
    const ready = runRail(join(ctx.universeRoot, 'ready'), {
      operation: 'catchup', host: 'sim-new-spot', wrapperExit: 1,
    }).observed;
    const subset = runRail(join(ctx.universeRoot, 'subset'), {
      operation: 'rail', hosts: 'sim-new-spot sim-permanent', failHost: 'sim-new-spot', remoteInstallExit: 41,
    }).observed;
    const unreachable = runRail(join(ctx.universeRoot, 'unreachable'), {
      operation: 'rail', hosts: 'sim-new-spot sim-permanent', unreachableHost: 'sim-new-spot',
    }).observed;
    const observed = {
      blockedExit: blocked.exit,
      blockedStatus: blocked.status,
      blockedReason: blocked.reason,
      readyExit: ready.exit,
      readyStatus: ready.status,
      readyReason: ready.reason,
      readySha: ready.admittedSha,
      subsetExit: subset.exit,
      failedSha: subset.spotSha,
      successfulSha: subset.permanentSha,
      unreachableExit: unreachable.exit,
      reachableSha: unreachable.permanentSha,
    };
    const expected = {
      blockedExit: 1,
      blockedStatus: 'BLOCKED',
      blockedReason: 'installed SHA mismatch: installedSha=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb rc=41 logTail=installation failed before cron setup',
      readyExit: 0,
      readyStatus: 'READY',
      readyReason: 'verified',
      readySha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      subsetExit: 1,
      failedSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      successfulSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      unreachableExit: 1,
      reachableSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    };
    ctx.recorder.event('rail-catchup.host-result', observed);
    const differences = Object.entries(expected)
      .filter(([key, value]) => observed[key as keyof typeof observed] !== value)
      .map(([key, value]) => `${key}: expected ${JSON.stringify(value)}, observed ${JSON.stringify(observed[key as keyof typeof observed])}`);
    return differences.length ? { ok: false, diff: differences.join('\n'), reason: 'Unexpected rail result' } : { ok: true };
  },
}];
