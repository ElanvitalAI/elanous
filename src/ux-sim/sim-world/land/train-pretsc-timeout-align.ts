import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadLandChecksPolicy, runRemoteCheck, type LandCheckKind, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { loadLandTrainPolicyFile, sh } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-PRETSC-TIMEOUT-ALIGN',
  title: 'Slot wait consumes the aligned pre-tsc budget and timeout kills the process group',
  async run(ctx) {
    const policy = loadLandChecksPolicy();
    const train = parseLandTrainPolicy(loadLandTrainPolicyFile());
    if (policy.timeoutSec.tsc !== train.freshness.pretscTimeoutSec) return { ok: false, reason: 'pre-tsc limits differ', diff: JSON.stringify({ remote: policy.timeoutSec.tsc, train: train.freshness.pretscTimeoutSec }) };
    const slots = policy.slots!;
    const total = (slots.memReserveGb + slots.memGb.tsc + slots.memGb.isolation) * 1048576;
    const observe = (kind: LandCheckKind) => {
      let now = 0;
      let probes = 0;
      let budget = -1;
      const io: RemoteIo = {
        createBundle: () => null, copy: () => false, removeLocal: () => {}, now: () => now,
        sleep: ms => { now += ms; },
        probe: () => ({ status: 0, stdout: `${total}\n${++probes === 1 ? 0 : total}\n0\n0` }),
        ssh: (_host, _args, _script, ms) => { budget = ms; return { status: 0, stdout: `${kind === 'tsc' ? 'TSC' : 'ISOLATION'}_PREFLIGHT result=passed`, stderr: '' }; },
      };
      const result = runRemoteCheck(kind, { pr: '1', head: 'a', main: 'b', tree: ctx.universeRoot, hosts: ['sim-host'] }, io, policy);
      return { budget, waited: now, status: result.status };
    };
    const tsc = observe('tsc');
    const isolation = observe('isolation');
    if (tsc.status !== 'passed' || tsc.waited <= 0 || tsc.budget !== policy.timeoutSec.tsc * 1000 - tsc.waited || isolation.status !== 'passed' || isolation.budget !== policy.timeoutSec.isolation * 1000) {
      return { ok: false, reason: 'remote deadline or isolation preservation failed', diff: JSON.stringify({ tsc, isolation }) };
    }
    const timeoutMs = policy.sshConnectTimeoutSec * 100;
    const marker = join(ctx.universeRoot, 'child-term');
    const command = `trap ':' TERM; sh -c 'trap "echo terminated > \\\"$1\\\"; exit" TERM; sleep ${policy.sshConnectTimeoutSec} & wait' sh "$1" & wait`;
    const result = await sh('sh', ['-c', command, 'sh', marker], { cwd: ctx.universeRoot, timeoutMs, killGraceMs: timeoutMs });
    const childTerminated = existsSync(marker);
    ctx.recorder.event('pretsc.timeout-alignment', { tsc, isolation, timeoutRc: result.rc, childTerminated });
    if (result.rc !== 124 || !childTerminated) return { ok: false, reason: 'process group timeout failed', diff: JSON.stringify({ result, childTerminated }) };
    return { ok: true };
  },
}];
