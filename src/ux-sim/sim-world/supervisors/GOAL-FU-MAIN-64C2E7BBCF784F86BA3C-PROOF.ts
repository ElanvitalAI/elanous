import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { runDiedBatch } from '../fleet/fleet-died-prelaunch-no-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-64C2E7BBCF784F86BA3C-PROOF',
  title: 'Dead PID harvest preserves the shipped cooldown and pinned regression',
  async run(ctx) {
    // The fixture enters real harvest and placement with a fake remote home and clock.
    ctx.recorder.step('harvest-and-place');
    const prelaunch = runDiedBatch(join(ctx.universeRoot, 'prelaunch'), 'prelaunch');
    const deadPid = runDiedBatch(join(ctx.universeRoot, 'dead-pid'), 'dead-pid');
    ctx.recorder.event('fleet.harvest', { prelaunch, deadPid });
    const expectedGoals = [{ status: 'verified', attempts: 0 }, { status: 'verified', attempts: 2 }];
    const checks: [boolean, string][] = [
      [prelaunch.state === 'refused' && deadPid.state === 'refused', 'both dead batches must be refused'],
      [JSON.stringify(prelaunch.goals) === JSON.stringify(expectedGoals), 'prelaunch goals and attempts must be preserved'],
      [JSON.stringify(deadPid.goals) === JSON.stringify(expectedGoals), 'dead PID goals and attempts must be preserved'],
      [prelaunch.hold === undefined && JSON.stringify(prelaunch.launched) === '["hand-a"]', 'prelaunch must not hold the host'],
      [deadPid.hold?.until === '2026-12-07T00:20:00.000Z' && JSON.stringify(deadPid.launched) === '[]', 'dead PID must hold the host for 20 minutes'],
      [JSON.stringify(prelaunch.prelaunchEvents) === '[{"kind":"batch-died-prelaunch","batch":"fc-placed","host":"hand-a"}]', 'prelaunch must record its batch and host'],
      [JSON.stringify(deadPid.prelaunchEvents) === '[]', 'dead PID must not be reported as prelaunch'],
    ];
    const failed = checks.find(([ok]) => !ok);
    if (failed) return simWorldFailure(failed[1], JSON.stringify({ prelaunch, deadPid }));

    // The landed change repairs the test expectation itself. Exercise that exact test
    // so reverting the repair cannot leave the scene falsely green.
    const result = spawnSync(process.execPath, ['test', 'src/kit/fleet-conductor/died-prelaunch.sim.test.ts', '-t', 'harvest of a dead-pid batch leaves host held=true'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('pinned-regression', { status: result.status, signal: result.signal, error: result.error?.message, output: output.slice(-3000) });
    if (result.status !== 0 || result.error || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure('pinned dead PID regression did not pass', output.slice(-1500));
    }
    return { ok: true };
  },
}];
