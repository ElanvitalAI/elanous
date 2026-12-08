import { join } from 'node:path';
import { loadLandChecksPolicy, runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import type { SimWorldScenario } from '../types.js';

const hosts = ['fixture-first', 'fixture-second'];
const freeSlot = '67108864\n67108864\n0\n0\n';
const fullSlots = '67108864\n16777216\n8\n0\n';

export function replayLandingChecks(universeRoot: string) {
  const policy = loadLandChecksPolicy();
  const input = { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: universeRoot, hosts };
  const replay = (probeOutput: string, firstExit: number) => {
    let elapsed = 0;
    const attempts: string[] = [];
    const io: RemoteIo = {
      createBundle: tree => join(tree, 'synthetic.bundle'),
      copy: () => true,
      removeLocal: () => {},
      now: () => elapsed,
      sleep: ms => { elapsed += ms; },
      probe: () => ({ status: 0, stdout: probeOutput }),
      ssh: host => {
        attempts.push(host);
        const status = host === hosts[0] ? firstExit : 0;
        const stdout = status === 124 ? '' : `TSC_PREFLIGHT result=${status === 0 ? 'passed' : 'failed'}\n`;
        return { status, stdout, stderr: '' };
      },
    };
    const result = runRemoteCheck('tsc', input, io, policy);
    return { rc: result.rc, line: result.line, elapsed, attempts, tried: result.tried.map(row => row.status) };
  };
  return {
    unreadable: replay('', 0),
    saturated: replay(fullSlots, 0),
    timeout: replay(freeSlot, 124),
    typeError: replay(freeSlot, 1),
  };
}

export const expectedLandingChecks = {
  unreadable: { rc: 2, line: 'TSC_PREFLIGHT result=unmeasured reason=slots-unmeasured', elapsed: 0, attempts: [], tried: ['skipped', 'skipped'] },
  saturated: { rc: 2, line: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot waited=120s', elapsed: 120_000, attempts: [], tried: ['skipped', 'skipped'] },
  timeout: { rc: 0, line: 'TSC_PREFLIGHT result=passed', elapsed: 0, attempts: ['fixture-first', 'fixture-second'], tried: ['unmeasured', 'passed'] },
  typeError: { rc: 1, line: 'TSC_PREFLIGHT result=failed', elapsed: 0, attempts: ['fixture-first'], tried: ['failed'] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TA-LAND-LAND-TSC-TIMEOUT',
  title: 'Landing typecheck distinguishes runner failures from capacity and retries another host',
  async run(ctx) {
    const actual = replayLandingChecks(ctx.universeRoot);
    ctx.recorder.event('landing-typecheck', actual);
    return JSON.stringify(actual) === JSON.stringify(expectedLandingChecks)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expectedLandingChecks)}, got ${JSON.stringify(actual)}` };
  },
}];
