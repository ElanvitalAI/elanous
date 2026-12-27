// REHEARSAL-CALL-IS-TOLD-AGAIN — A failed rehearsal call refused once reaches the owner on a later tick with the step log error line
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRehearsal,
  loadRun,
  readLedger,
  rehearsalKey,
  tickRelease,
  type ExecDeps,
} from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'REHEARSAL-CALL-IS-TOLD-AGAIN';
const EXPECTED_ERROR_LINE = 'ERR_SYNTHETIC_PREPARE_BOOM: missing release artifact';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'A failed rehearsal call refused once reaches the owner on a later tick with the step log error line',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'rehearsal-call-retry-'));
      const prevState = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = stateRoot;
      try {
        const version = '0.4.28';
        const rk = rehearsalKey(version);
        let now = new Date('2026-12-25T13:00:00.000Z');
        const clock = {
          rehearsalAt: '2026-12-25T13:00:00.000Z',
          cutAt: '2026-12-25T14:00:00.000Z',
          publishAt: '2026-12-25T16:00:00.000Z',
        };
        const planOptions = {
          repo: join(stateRoot, 'repo'),
          versionNotes: join(stateRoot, 'notes.md'),
          pregateHosts: ['sim-host'],
          pregateHost: 'sim-host',
        };
        mkdirSync(planOptions.repo, { recursive: true });
        writeFileSync(planOptions.versionNotes, '# notes\n');
        createRehearsal(stateRoot, { version, clock }, now, planOptions);

        let pid = 2000;
        let relPostAttempts = 0;
        const delivered: { to: string; kind: string; body: string }[] = [];
        const deps: ExecDeps = {
          now: () => now,
          stateRoot,
          mode: () => 'live',
          probes: {
            now: () => now,
            watch: async () => null,
            mtimeMs: () => null,
            readJson: () => null,
            readLines: () => [],
            cells: async () => [],
            idleSeats: async () => [],
            landedCount: async () => 0,
            handsUpCount: async () => 0,
            publishedVersions: async () => [],
            installedVersion: async () => null,
          },
          detect: async () => null,
          start: (step, _cmd, logPath, rcPath) => {
            const p = ++pid;
            if (step.id === 'prepare') {
              writeFileSync(logPath, `start ${step.id}\n${EXPECTED_ERROR_LINE}\ncleanup complete\n`);
              writeFileSync(rcPath, '1\n');
            } else {
              writeFileSync(logPath, `start ${step.id}\n`);
              writeFileSync(rcPath, '0\n');
            }
            return p;
          },
          alive: () => false,
          post: (to, kind, body) => {
            if (to === 'REL' && body.includes('real cut will be blocked')) {
              relPostAttempts += 1;
              if (relPostAttempts === 1) throw new Error('mail store busy: connection refused');
            }
            delivered.push({ to, kind, body });
            return `msg#${delivered.length}`;
          },
          planOptions,
        };

        for (let m = 0; m < 30 && !loadRun(stateRoot, rk)?.done; m += 1) {
          await tickRelease(rk, deps);
          now = new Date(now.getTime() + 60_000);
        }

        const afterFinish = loadRun(stateRoot, rk);
        const deliveredAtFinish = delivered.filter(m => m.to === 'REL').length;
        const ledgerAtFinish = readLedger(stateRoot, rk).filter(e => e.kind === 'wake-failed').length;

        // Later tick: mail store now accepts the retried notification.
        await tickRelease(rk, deps);
        now = new Date(now.getTime() + 60_000);
        const deliveredAfterRetry = delivered.filter(m => m.to === 'REL').length;

        // Extra tick: must not send a duplicate notification.
        await tickRelease(rk, deps);
        const deliveredAfterExtra = delivered.filter(m => m.to === 'REL').length;

        const notice = delivered.find(m => m.to === 'REL');
        const retriedOnLaterTick = afterFinish?.done === true
          && deliveredAtFinish === 0
          && ledgerAtFinish === 1
          && relPostAttempts === 2
          && deliveredAfterRetry === 1
          && deliveredAfterExtra === 1;
        const carriesStepErrorLine = !!notice
          && notice.body.includes('prepare')
          && notice.body.includes('exit 1')
          && notice.body.includes('real cut will be blocked')
          && notice.body.includes(EXPECTED_ERROR_LINE);

        ctx.recorder.event('release.rehearsal.call-retry', {
          postAttempts: relPostAttempts,
          deliveredAtFinish,
          deliveredAfterRetry,
          deliveredAfterExtra,
          ledgerAtFinish,
          carriesStepErrorLine,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 2,
          completed: (retriedOnLaterTick ? 1 : 0) + (carriesStepErrorLine ? 1 : 0),
          hints: 0,
          calls: relPostAttempts,
        });

        if (retriedOnLaterTick && carriesStepErrorLine) return { ok: true };
        return simWorldFailure(
          !retriedOnLaterTick ? 'failed-rehearsal-call-not-retried-on-later-tick' : 'failed-rehearsal-call-missing-step-log-error-line',
          JSON.stringify({ relPostAttempts, deliveredAtFinish, deliveredAfterRetry, deliveredAfterExtra, ledgerAtFinish, delivered }),
        );
      } finally {
        if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevState;
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
