// RESERVED-R2-CAPSULE-GATE-2 — Held hosts keep admitted capsules running
// Active newWorkHold refuses new capsule pregate admission while allowing already-admitted capsules to finish.
import {
  capsulePregateAfterDone,
  runCapsulePregate,
  type CapsulePregatePolicy,
  type CapsulePregatePorts,
} from '../../../worker/capsule-pregate.js';
import type { SimWorldScenario } from '../types.js';

const policy: CapsulePregatePolicy = {
  enabled: true,
  hostEnv: ['PREGATE_SELF_HOST'],
  skipOnHq: true,
  args: ['--light'],
  timeoutMin: 40,
  readyStatuses: ['LIGHT_PASS_NOT_FULL_GATE'],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M4-RESERVED-DEVICE-KEEPS-RUNNING',
    title: 'Held hosts keep admitted capsules running',
    async run(ctx) {
      const calls: string[] = [];
      const ports: CapsulePregatePorts = {
        isGitCheckout: () => true,
        run: async () => {
          calls.push('run');
          return { code: 0, stdout: '{"status":"LIGHT_PASS_NOT_FULL_GATE"}' };
        },
        ready: async (pr) => {
          calls.push(`ready:${pr}`);
          return true;
        },
      };
      const base = {
        checkout: ctx.universeRoot,
        policy,
        env: { PREGATE_SELF_HOST: 'worker-held' },
        hostname: 'worker-held',
        hqHost: 'hq-host',
        home: ctx.universeRoot,
        newWorkHold: true,
      };
      const newRefused = await runCapsulePregate({ ...base, pr: 44001 }, ports);
      const afterDoneRefused = await capsulePregateAfterDone(ctx.universeRoot, 'a'.repeat(40), {
        policy,
        ports,
        env: { PREGATE_SELF_HOST: 'worker-held' },
        hostname: 'worker-held',
        hqHost: 'hq-host',
        newWorkHold: true,
        prForHead: async () => {
          calls.push('prForHead');
          return 44002;
        },
      });
      const admittedFinished = await runCapsulePregate({ ...base, pr: 44003, admitted: true }, ports);

      const actual = { newRefused, afterDoneRefused, admittedFinished, calls };
      const expected = {
        newRefused: {
          state: 'draft',
          host: 'worker-held',
          status: null,
          line: 'capsule pregate refused: newWorkHold active on worker-held: reserved · #44001 stays draft',
        },
        afterDoneRefused: {
          state: 'draft',
          host: 'worker-held',
          status: null,
          line: 'capsule pregate refused: newWorkHold active on worker-held: reserved',
        },
        admittedFinished: {
          state: 'ready',
          host: 'worker-held',
          status: 'LIGHT_PASS_NOT_FULL_GATE',
          line: 'capsule pregate on worker-held: LIGHT_PASS_NOT_FULL_GATE · #44003 ready',
        },
        calls: ['run', 'ready:44003'],
      };

      ctx.recorder.event('capsule-pregate.hold', actual);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return {
          ok: false,
          reason: 'reserved-device-capsule-hold-mismatch',
          diff: JSON.stringify({ actual, expected }),
        };
      }
      return { ok: true };
    },
  },
];
