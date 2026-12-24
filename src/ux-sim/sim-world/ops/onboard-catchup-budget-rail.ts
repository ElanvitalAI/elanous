import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onboardHost } from '../../../res-graphs/onboard-door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONBOARD-CATCHUP-BUDGET-RAIL',
  title: 'Onboard catch-up waits for the rail and records budget kills',
  async run(ctx) {
    const childProcess = require('node:child_process') as typeof import('node:child_process');
    const spawnSync = childProcess.spawnSync;
    const dir = join(ctx.universeRoot, 'onboard-catchup');
    mkdirSync(dir, { recursive: true });
    const actuator = join(dir, 'actuator');
    writeFileSync(actuator, `#!/bin/sh
set -eu
case "$1" in
  detect) echo '{"os":"linux","cpus":4,"ramGiB":16,"container":"none"}' ;;
  sanitize|auth|smoke) ;;
  catchup)
    echo 'catchup pending'
    case "$2" in
      rebooted) sleep 1.2; echo 'rail ready' ;;
      current) echo 'already current' ;;
      failed) echo 'rail-catchup: clone failed' >&2; exit 7 ;;
      stalled) echo 'rail progress' >&2; exec sleep 4 ;;
    esac ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });

    const oldActuator = process.env.ELANOUS_RES_ACTUATOR;
    const oldSmokePr = process.env.ELANOUS_RES_SMOKE_PR;
    process.env.ELANOUS_RES_ACTUATOR = actuator;
    process.env.ELANOUS_RES_SMOKE_PR = 'sim-smoke';
    try {
      for (const [host, expected] of Object.entries({
        rebooted: ['registered', 'rail ready', ['detect', 'sanitize', 'catchup', 'auth', 'smoke']],
        current: ['registered', 'already current', ['detect', 'sanitize', 'catchup', 'auth', 'smoke']],
        failed: ['incident', 'catchup', 7, 'rail-catchup: clone failed', ['detect', 'sanitize', 'catchup']],
        stalled: ['incident', 'catchup', 1, 'budget-kill: catch-up exceeded 1900000 ms', ['detect', 'sanitize', 'catchup']],
      })) {
        const calls: string[] = [];
        const budgets: number[] = [];
        // Scale the clock at the process boundary. Bun still starts and times out the fake actuator.
        childProcess.spawnSync = ((file: string, args: string[], options: { timeout: number; encoding: 'utf8' }) => {
          if (file !== actuator) return spawnSync(file, args, options);
          calls.push(args[0]);
          if (args[0] !== 'catchup') return spawnSync(file, args, options);
          budgets.push(options.timeout);
          return spawnSync(file, args, { ...options, timeout: options.timeout / 1000 });
        }) as typeof spawnSync;
        const root = join(dir, host);
        const result = await onboardHost(root, host, { requester: 'sim', reason: 'Reboot recovery' });
        const incidents = readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n')
          .map(line => JSON.parse(line)).filter(row => row.kind === 'onboard-incident');
        const observed = result.outcome === 'registered'
          ? [result.outcome, result.steps.find(step => step.step === 'catchup')?.tail, calls]
          : [result.outcome, result.step, result.rc, result.reason, calls];
        const recorded = incidents.map(row => [row.step, row.exit, row.reason]);
        const expectedReceipts = expected[0] === 'incident' ? [expected.slice(1, 4)] : [];
        ctx.recorder.event('onboard.catchup', { host, budgets, observed, recorded });
        if (JSON.stringify(observed) !== JSON.stringify(expected) ||
            JSON.stringify(recorded) !== JSON.stringify(expectedReceipts) ||
            JSON.stringify(budgets) !== '[1900000]') {
          return { ok: false, diff: `${host}: got ${JSON.stringify({ observed, recorded, budgets })}, expected ${JSON.stringify(expected)} and a 1900000 ms catch-up budget` };
        }
      }
    } finally {
      childProcess.spawnSync = spawnSync;
      if (oldActuator === undefined) delete process.env.ELANOUS_RES_ACTUATOR;
      else process.env.ELANOUS_RES_ACTUATOR = oldActuator;
      if (oldSmokePr === undefined) delete process.env.ELANOUS_RES_SMOKE_PR;
      else process.env.ELANOUS_RES_SMOKE_PR = oldSmokePr;
    }
    return { ok: true };
  },
}];
