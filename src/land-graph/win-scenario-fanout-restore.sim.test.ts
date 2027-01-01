import { expect, test } from 'bun:test';
import { fanout } from './win-scenario-fanout.js';
import { withSnapshot, type PrlRun } from './win-scenario-prlctl-transport.js';
import { fakeCarrier } from '../ux-sim/sim-world/desktop/win-scenario-prlctl-transport.js';

test('a started PC with failed restoration is reported as not restored', async () => {
  let started = false;
  let switches = 0;
  const device: PrlRun = args => {
    if (args[0] === 'list' && args.includes('-j') && args.includes('-a')) return { status: 0, stdout: JSON.stringify([{ status: 'suspended' }]) };
    if (args[0] === 'list' && args.includes('-j') && args.includes('-i')) return { status: 0, stdout: JSON.stringify([{ Hardware: { memory: { size: '16384Mb' }, cpu: { cpus: 6 } } }]) };
    if (args[0] === 'snapshot-switch') return { status: ++switches === 1 ? 0 : 1, stdout: '' };
    if (args[0] === 'status') return { status: 0, stdout: 'VM made-up-pc suspended' };
    return { status: 0, stdout: '' };
  };
  const result = await fanout([{
    target: 'prl:made-up-pc@made-up-carrier',
    kind: 'prl',
    run: () => withSnapshot({ host: 'made-up-carrier', vm: 'made-up-pc', snapshot: 'base' }, device, async () => {
      started = true;
      return { result: 'pass' };
    }, undefined, undefined, fakeCarrier),
  }]);
  expect(started).toBe(true);
  expect(switches).toBe(2);
  expect(result.result).toBe('fail');
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0]).toMatchObject({
    target: 'prl:made-up-pc@made-up-carrier', result: 'not-restored', run: 'pass',
    restore: { ok: false, state: 'suspended' },
  });
});
