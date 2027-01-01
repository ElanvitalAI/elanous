// A-NOTICE-LONG-PAST-STOPS-NOTHING (1 January): msb1 held a «being taken away» notice of 31 December 10:25, gone by 10:30. The
// command that wrote it was cut before it took the notice away. For 20 hours the supervisor of every check on msb1 read it as «this
// server is leaving» and ended the check within three minutes: 512 checks of six kinds. The real supervisor script is run by the
// test file beside this one (a played home folder, a real shell), as the scene of the supervisor's bounds does.
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const TEST = 'src/ux-sim/sim-world/gate-host/a-notice-long-past-stops-nothing.test.ts', CASES = 7, WATCHDOG_MS = 240_000; // not-policy: seven real runs of a three-second check

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-NOTICE-LONG-PAST-STOPS-NOTHING',
  title: 'A «being taken away» notice whose time is long past stops no check and is said once; one that holds, or cannot be read, stops it',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', TEST], { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: WATCHDOG_MS });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    ctx.recorder.event('gate.remote.notice-past', { status: result.status, output: output.slice(-2000) });
    if (result.error || result.status !== 0 || !output.includes(`${CASES} pass`) || !/\b0 fail\b/u.test(output))
      return { ok: false, reason: 'the supervisor does not treat a notice by its time', diff: `${result.error ?? ''}\n${output.slice(-3000)}` };
    return { ok: true };
  },
}];
