import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLandChecksPolicy, runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import type { SimWorldScenario } from '../types.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { baseLockWaitSeconds, withBaseCacheLock } from '../../../../scripts/land/tsc-radius.js';

const hosts = ['fixture-first', 'fixture-second'];
const freeSlot = '67108864\n67108864\n0\n0\n';
const fullSlots = '67108864\n16777216\n8\n0\n';

export function replayLandingChecks(universeRoot: string) {
  const policy = loadLandChecksPolicy();
  const input = { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: universeRoot, hosts };
  const replay = (probeOutput: string, firstExit: number | null) => {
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
        const stdout = status === 124 ? '' : `TSC_PREFLIGHT result=${status === 0 || status === null ? 'passed' : 'failed'}\n`;
        return { status, stdout, stderr: '' };
      },
    };
    const result = runRemoteCheck('tsc', input, io, policy);
    return { rc: result.rc, line: result.line, elapsed, attempts, tried: result.tried.map(row => row.status) };
  };
  const radius = loadTscRadiusPolicy();
  const lockDir = mkdtempSync(join(universeRoot, 'base-lock-'));
  const lockPath = join(lockDir, 'base.lock');
  writeFileSync(lockPath, String(process.pid));
  const realNow = Date.now;
  const realWait = Atomics.wait;
  let clock = 0;
  let lockResult: unknown;
  let freeLockResult: unknown;
  try {
    Date.now = () => clock;
    Atomics.wait = (() => { clock += baseLockWaitSeconds(radius, policy) * 1000; return 'timed-out'; }) as typeof Atomics.wait;
    lockResult = withBaseCacheLock(lockPath, radius, policy, () => 'unexpected');
    freeLockResult = withBaseCacheLock(join(lockDir, 'free.lock'), radius, policy, () => 'passed');
  } finally {
    Date.now = realNow;
    Atomics.wait = realWait;
    rmSync(lockDir, { recursive: true, force: true });
  }
  return {
    baseLockWaitSec: baseLockWaitSeconds(radius, policy),
    baseLock: lockResult,
    freeLock: freeLockResult,
    unreadable: replay('', 0),
    saturated: replay(fullSlots, 0),
    timeout: replay(freeSlot, 124),
    terminated: replay(freeSlot, null),
    typeError: replay(freeSlot, 1),
  };
}

export const expectedLandingChecks = {
  baseLockWaitSec: 120, // graphs/policies/land-checks-remote.yaml slots.wait_sec
  baseLock: { lockTimeout: true },
  freeLock: 'passed',
  unreadable: { rc: 2, line: 'TSC_PREFLIGHT result=unmeasured reason=slots-unmeasured', elapsed: 0, attempts: [], tried: ['skipped', 'skipped'] },
  saturated: { rc: 2, line: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot waited=120s', elapsed: 120_000, attempts: [], tried: ['skipped', 'skipped'] },
  timeout: { rc: 0, line: 'TSC_PREFLIGHT result=passed', elapsed: 0, attempts: ['fixture-first', 'fixture-second'], tried: ['unmeasured', 'passed'] },
  terminated: { rc: 0, line: 'TSC_PREFLIGHT result=passed', elapsed: 0, attempts: ['fixture-first', 'fixture-second'], tried: ['unmeasured', 'passed'] },
  typeError: { rc: 1, line: 'TSC_PREFLIGHT result=failed', elapsed: 0, attempts: ['fixture-first'], tried: ['failed'] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TA-LAND-LAND-TSC-TIMEOUT-OPS',
  title: 'Landing typecheck distinguishes runner failures from capacity and retries another host',
  async run(ctx) {
    const actual = replayLandingChecks(ctx.universeRoot);
    ctx.recorder.event('landing-typecheck', actual);
    return JSON.stringify(actual) === JSON.stringify(expectedLandingChecks)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expectedLandingChecks)}, got ${JSON.stringify(actual)}` };
  },
}];
