// FU-MAIN-BF90B7403B26F3AA5361 — Isolate ELANOUS_TRACK and ELANOUS_TRAIN_RUNNER in pr-cli.test.ts
import { spawnSync } from 'node:child_process';
import { authorizePrLandDirectMerge } from '../../../cli/pr-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-BF90B7403B26F3AA5361',
    title: 'Isolate ELANOUS_TRACK and ELANOUS_TRAIN_RUNNER in pr-cli.test.ts',
    async run(ctx) {
      const refused = authorizePrLandDirectMerge({}, { ELANOUS_TRACK: 'MISSION-test-ambient' } as unknown as NodeJS.ProcessEnv);
      if (refused.allowed !== false || refused.seat !== 'MISSION-test-ambient') {
        return simWorldFailure(`expected MISSION-test-ambient to be refused, got ${JSON.stringify(refused)}`, 'authz');
      }
      const allowed = authorizePrLandDirectMerge({}, {} as unknown as NodeJS.ProcessEnv);
      if (allowed.allowed !== true) {
        return simWorldFailure(`expected empty env to be allowed, got ${JSON.stringify(allowed)}`, 'authz');
      }

      const prTest = spawnSync(
        'bun',
        ['test', 'test/cli/pr-cli.test.ts', '-t', '명시된 --commit-message'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            ELANOUS_TRACK: 'MISSION-test-ambient',
            ELANOUS_TRAIN_RUNNER: '1',
          },
          timeout: 30_000,
        },
      );
      const prOut = `${prTest.stdout ?? ''}\n${prTest.stderr ?? ''}`;
      ctx.recorder.event('pr-cli-test', { status: prTest.status, passed: prOut.includes('1 pass') });
      if (prTest.status !== 0 || !prOut.includes('1 pass') || !prOut.includes('0 fail')) {
        return simWorldFailure(`pr-cli.test.ts failed under ambient ELANOUS_TRACK: status=${prTest.status}\n${prOut}`, 'pr-cli-test');
      }

      const simTest = spawnSync(
        'bun',
        ['test', 'src/ux-sim/sim-world/ops/main-protect-land-stamp.sim.test.ts'],
        { encoding: 'utf8', timeout: 30_000 },
      );
      const simOut = `${simTest.stdout ?? ''}\n${simTest.stderr ?? ''}`;
      ctx.recorder.event('main-protect-land-stamp', { status: simTest.status, passed: simOut.includes('1 pass') });
      if (simTest.status !== 0 || !simOut.includes('1 pass') || !simOut.includes('0 fail')) {
        return simWorldFailure(`main-protect-land-stamp.sim.test.ts failed: status=${simTest.status}\n${simOut}`, 'sim-test');
      }

      return { ok: true };
    },
  },
];
